'use strict';

/**
 * A ticket without an account (HELP_GUEST_TICKETS=on, off by default). Somebody who will not sign in still gets one
 * conversation with staff: the ticket's requester is guest:gst_<ULID>, and a private link /t/<key> is the only way
 * back to it (migrations/0007_guest_tickets.sql).
 *
 *   key    43 base64url characters (256 bits), shown once on the page that answers the form. Only sha256(key) is
 *          stored, so a read of the database cannot open a ticket.
 *   form   every form carries a one-time id, and the key is HMAC(this process's secret, form id). A double click or a
 *          resent form derives the same key, finds its ticket by sha256(form id) and shows the same link again for
 *          store.REPEAT_WINDOW_MS. Later, after a restart, or once the link was stopped, it shows no link and opens
 *          no second ticket.
 *   stop   the person can turn the link off: it then opens nothing, the email they gave is erased, and staff keep the
 *          conversation. Stopping twice is stopping once.
 *   flood  per address the help.ticket.guest budget (server/http/caller-limits.js); every guest together at most
 *          config.guest.perHour new tickets an hour, counted under one lock so two at once cannot both pass.
 */
const crypto = require('crypto');
const store = require('./store');
const { DEFAULT_STATE } = require('./tickets');

const KEY = /^[A-Za-z0-9_-]{43}$/;
const FORM = /^[A-Za-z0-9_-]{22}$/;
const CONTACT = /^[^\s@<>"]{1,64}@[^\s@<>"]+\.[^\s@<>"]+$/;
const SECRET = crypto.randomBytes(32);
const HOUR_MS = 60 * 60 * 1000;
const formsOpened = new Map();

const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const isKey = (key) => KEY.test(String(key || ''));
const isFormId = (form) => FORM.test(String(form || ''));
const isGuest = (requester) => String(requester || '').startsWith('guest:');
const newFormId = () => {
    const form = crypto.randomBytes(16).toString('base64url');
    formsOpened.set(form, Date.now());
    if (formsOpened.size > 2000) for (const [id, at] of formsOpened) if (at < Date.now() - HOUR_MS) formsOpened.delete(id);
    return form;
};
const keyForHash = (hash, secret) => crypto.createHmac('sha256', secret).update(String(hash)).digest('base64url');
const keyFor = (form, secret = SECRET) => keyForHash(sha(form), secret);

/** Language-independent word boundaries; scripts written without spaces count by their letters. */
function probablySpam(subject, body, form, now = Date.now()) {
    const words = `${subject} ${body}`.match(/\p{L}{2,}/gu) || [];
    const letters = `${subject}${body}`.match(/\p{L}/gu) || [];
    const opened = formsOpened.get(form);
    formsOpened.delete(form);
    const tooFast = opened != null && now - opened < 1200;
    return letters.length < 12 || (words.length < 3 && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{4,}/u.test(`${subject}${body}`)) || (tooFast && words.length < 6);
}

/** An email the person chose to give: none is fine; one that is not an address is refused, not dropped. */
function cleanContact(value) {
    const v = String(value == null ? '' : value).trim();
    if (!v) return { ok: true, contact: null };
    if (v.length > 254 || !CONTACT.test(v)) return { ok: false, detail: 'Email: leave it empty, or give an address like name@example.org.' };
    return { ok: true, contact: v };
}

/**
 * Open a guest ticket from one form. Answers { status, row, key }:
 *   new    the ticket was opened; key is its link's key, to show this once
 *   again  this form was just sent (a double click): the same ticket and the same key
 *   sent   this form was sent before and its link cannot be shown again (too late, restarted or stopped)
 *   full   every guest together is over the hour's number; nothing was saved
 */
async function create(s, { form, site, subject, pageUrl, body, contact, perHour, trap = '', secret = SECRET }) {
    const key = keyFor(form, secret);
    return s.tx(async () => {
        await store.lock(s, 'help_tickets:guest');
        const seen = await s.db.maybe('SELECT id, guest_key, guest_stopped_at, created_at FROM help_tickets WHERE guest_form = $1', [sha(form)]);
        if (seen) {
            const again = seen.guest_key === sha(key) && !seen.guest_stopped_at && seen.created_at >= store.since(s);
            return { status: again ? 'again' : 'sent', row: await store.get(s, seen.id), key: again ? key : null };
        }
        const recent = await s.db.value('SELECT count(*) FROM help_tickets WHERE guest_form IS NOT NULL AND created_at >= $1',
            [new Date(s.now() - HOUR_MS).toISOString()]);
        if (Number(recent) >= perHour) return { status: 'full', row: null, key: null };
        const contactHash = contact ? sha(contact.trim().toLowerCase()) : null;
        const fromAddress = contactHash ? Number(await s.db.value('SELECT count(*) FROM help_tickets WHERE guest_contact_hash = $1 AND created_at >= $2',
            [contactHash, new Date(s.now() - 24 * HOUR_MS).toISOString()])) : 0;
        const spam = Boolean(trap) || fromAddress >= 3 || probablySpam(subject, body, form);
        const at = s.iso();
        const id = s.newId('tkt');
        const requester = `guest:${s.newId('gst')}`;
        await s.db.query(
            `INSERT INTO help_tickets (id, requester, site, subject, state, page_url, guest_key, guest_form, guest_contact, guest_contact_hash, guest_mail_consent_at, probably_spam_at, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13)`,
            // The form this address was given on says staff's answer is mailed to it once: that is the consent.
            [id, requester, site || '', subject, DEFAULT_STATE, pageUrl || null, sha(key), sha(form), contact || null, contactHash, contact ? at : null, spam ? at : null, at]);
        await s.db.query(
            'INSERT INTO help_messages (id, ticket_id, author, role, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
            [s.newId('msg'), id, requester, 'person', body, at]);
        return { status: 'new', row: await store.get(s, id), key };
    });
}

/** The ticket a key opens, or null: a wrong key, a stopped link and a malformed one all open nothing. */
async function open(s, key) {
    if (!isKey(key)) return null;
    const hit = await s.db.maybe('SELECT id FROM help_tickets WHERE guest_key = $1 AND guest_stopped_at IS NULL', [sha(key)]);
    return hit ? store.get(s, hit.id) : null;
}

/** A reply through the link. The link is checked again under the ticket's lock, so a stop that won the race wins. */
async function reply(s, key, ticketId, body) {
    return s.tx(async () => {
        await store.lockMessages(s, ticketId);
        const row = await open(s, key);
        if (!row || row.id !== ticketId) return null;
        return store.append(s, ticketId, { author: row.requester, role: 'person', body });
    });
}

/** Turn the link off and erase the email given. True when the key is this ticket's (stopped now or before). */
async function stop(s, key, ticketId) {
    if (!isKey(key)) return false;
    return s.tx(async () => {
        await store.lockMessages(s, ticketId);
        const hit = await s.db.maybe(
            `UPDATE help_tickets SET guest_stopped_at = COALESCE(guest_stopped_at, $3), guest_contact = NULL
             WHERE id = $1 AND guest_key = $2 RETURNING id`, [String(ticketId), sha(key), s.iso()]);
        return Boolean(hit);
    });
}

module.exports = { create, open, reply, stop, cleanContact, isKey, isFormId, isGuest, newFormId, keyForHash };
