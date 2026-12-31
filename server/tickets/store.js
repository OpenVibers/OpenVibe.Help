'use strict';

/**
 * Tickets and their conversation in OpenVibe.Help's own database (migrations/0002_tickets.sql). Every function
 * takes the store (server/db.js createStore) first, so the clock and the id generator are the store's.
 *
 * A ticket is one conversation: it is created with its first message, and every later message is a reply.
 * `updated_at` moves on a reply, so a list can be read as "what is waiting on us".
 */

const { DEFAULT_STATE } = require('./tickets');

const LIMIT_MAX = 100;
const clampLimit = (n, def = 20) => Math.min(LIMIT_MAX, Math.max(1, Number.parseInt(n, 10) || def));

// guest_contact is for staff only (an email a guest chose to give); the wire (tickets.toWire) never carries it.
const COLS = 'id, requester, site, subject, state, page_url, guest_contact, safety_reason, safety_report, created_at, updated_at';

/**
 * A double click or a resent form posts the same thing twice: within this window, the same person sending the same
 * ticket (or the same reply to the same ticket) gets the one already saved back instead of a second copy.
 */
const REPEAT_WINDOW_MS = 2 * 60 * 1000;
const since = (s) => new Date(s.now() - REPEAT_WINDOW_MS).toISOString();
// The check and the insert hold one lock per person (or ticket), so two requests at the same moment are queued.
const lock = (s, key) => s.db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);

/**
 * Create a ticket and its first message in one transaction: a ticket is never empty, and never sent twice. A safety
 * ticket (plan 110) is saved with its reason and safety_report 'pending' before its report is sent
 * (server/tickets/safety.js). A repeat is the same ticket only with the same safety reason, and comes back marked
 * `repeat: true` so the caller does not send its safety report a second time.
 */
async function create(s, { requester, site, subject, pageUrl, body, role = 'person', safetyReason = null }) {
    return s.tx(async () => {
        await lock(s, `help_tickets:${requester}`);
        const repeat = await s.db.maybe(
            `SELECT t.id FROM help_tickets t JOIN help_messages m ON m.ticket_id = t.id AND m.created_at = t.created_at
             WHERE t.requester = $1 AND t.site = $2 AND t.subject = $3 AND t.page_url IS NOT DISTINCT FROM $4
               AND t.created_at >= $5 AND m.author = $1 AND m.body = $6 AND t.safety_reason IS NOT DISTINCT FROM $7
             ORDER BY t.id DESC LIMIT 1`,
            [requester, site || '', subject, pageUrl || null, since(s), body, safetyReason || null]);
        if (repeat) {
            const row = await get(s, repeat.id);
            return row && { ...row, repeat: true };
        }
        const at = s.iso();
        const id = s.newId('tkt');
        await s.db.query(
            `INSERT INTO help_tickets (id, requester, site, subject, state, page_url, safety_reason, safety_report, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
            [id, requester, site || '', subject, DEFAULT_STATE, pageUrl || null, safetyReason || null, safetyReason ? 'pending' : null, at]);
        await s.db.query(
            'INSERT INTO help_messages (id, ticket_id, author, role, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
            [s.newId('msg'), id, requester, role, body, at]);
        return get(s, id);
    });
}

const get = (s, id) => s.db.maybe(`SELECT ${COLS} FROM help_tickets WHERE id = $1`, [String(id)]);

/** One page of one person's tickets, newest first. */
async function listForRequester(s, requester, { limit = 20, before = null } = {}) {
    const n = clampLimit(limit);
    const rows = before
        ? await s.db.many(`SELECT ${COLS}, (SELECT count(*) FROM help_messages m WHERE m.ticket_id = help_tickets.id) AS message_count FROM help_tickets WHERE requester = $1 AND id < $2 ORDER BY id DESC LIMIT $3`, [requester, before, n + 1])
        : await s.db.many(`SELECT ${COLS}, (SELECT count(*) FROM help_messages m WHERE m.ticket_id = help_tickets.id) AS message_count FROM help_tickets WHERE requester = $1 ORDER BY id DESC LIMIT $2`, [requester, n + 1]);
    const page = rows.slice(0, n);
    return { rows: page, next: rows.length > n ? page[page.length - 1].id : null };
}

/** Staff: oldest tickets first, so a waiting person is never buried by new work. */
async function listForStaff(s, { site = null, state = null, limit = 20, before = null } = {}) {
    const n = clampLimit(limit);
    const where = [];
    const args = [];
    if (site) { args.push(site); where.push(`site = $${args.length}`); }
    if (state === 'spam') where.push('probably_spam_at IS NOT NULL');
    else {
        where.push('probably_spam_at IS NULL');
        if (state && state !== 'all') { args.push(state); where.push(`state = $${args.length}`); }
    }
    if (before) { args.push(before); where.push(`id > $${args.length}`); }
    const rows = await s.db.many(
        `SELECT ${COLS}, (SELECT count(*) FROM help_messages m WHERE m.ticket_id = help_tickets.id) AS message_count
         FROM help_tickets ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id ASC LIMIT $${args.length + 1}`,
        [...args, n + 1]);
    const page = rows.slice(0, n);
    return { rows: page, next: rows.length > n ? page[page.length - 1].id : null };
}

/** What staff are looking at: how many tickets are open, waiting or solved per state (and in total). */
async function staffCounts(s) {
    const rows = await s.db.many('SELECT state, count(*) AS n FROM help_tickets WHERE probably_spam_at IS NULL GROUP BY state');
    const out = { open: 0, waiting: 0, solved: 0, all: 0, spam: 0, needs_reply: 0, oldest_waiting_at: null };
    for (const r of rows) { out[r.state] = Number(r.n); out.all += Number(r.n); }
    const pending = await s.db.maybe(`SELECT count(*) AS n, min(t.updated_at) AS oldest
        FROM help_tickets t WHERE t.state = 'open' AND t.probably_spam_at IS NULL AND
        (SELECT m.role FROM help_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) = 'person'`);
    out.needs_reply = Number(pending?.n || 0);
    out.oldest_waiting_at = pending?.oldest || null;
    out.spam = Number(await s.db.value('SELECT count(*) FROM help_tickets WHERE probably_spam_at IS NOT NULL'));
    return out;
}

/**
 * How long a first staff reply has actually taken: the median over the most recent answered tickets, from this
 * service's own help_messages rows. It is a measurement, not a promise: when no ticket has had a staff reply yet
 * there is no number, and the page says that instead of guessing. A ticket's first person message is its
 * creation, so the clock starts there.
 */
async function replyStats(s, { sample = 200 } = {}) {
    const n = Math.min(500, Math.max(1, Number.parseInt(sample, 10) || 200));
    // The latest answered tickets, not the latest tickets: an old reply still counts even if the queue's newest
    // tickets are unanswered, so "not measured" can only mean no ticket ever had a staff reply.
    const rows = await s.db.many(
        `SELECT (EXTRACT(EPOCH FROM (r.replied_at::timestamptz - a.asked_at::timestamptz)) * 1000) AS ms
         FROM (SELECT ticket_id, MIN(created_at) AS asked_at
               FROM help_messages WHERE role = 'person' GROUP BY ticket_id) a
         JOIN (SELECT ticket_id, MIN(created_at) AS replied_at
               FROM help_messages WHERE role = 'staff' GROUP BY ticket_id) r
           ON r.ticket_id = a.ticket_id
         WHERE r.replied_at >= a.asked_at
         ORDER BY a.asked_at DESC LIMIT $1`, [n]);
    const durations = rows.map((row) => Number(row.ms)).filter((ms) => Number.isFinite(ms) && ms >= 0);
    if (!durations.length) return { answered: 0, medianMs: null };
    durations.sort((a, b) => a - b);
    const mid = Math.floor(durations.length / 2);
    const medianMs = durations.length % 2 ? durations[mid] : Math.round((durations[mid - 1] + durations[mid]) / 2);
    return { answered: durations.length, medianMs };
}

const messages = (s, ticketId) => s.db.many('SELECT id, author, role, body, created_at FROM help_messages WHERE ticket_id = $1 ORDER BY id', [String(ticketId)]);

/**
 * Append a reply and move updated_at. `role` is person or staff, decided by the caller's session. Null when the ticket
 * is gone (deleted after the caller read it: guest retention, spam expiry or an account's deletion).
 */
async function addMessage(s, ticketId, { author, role, body, state = null }) {
    return s.tx(async () => {
        await lockMessages(s, ticketId);
        return append(s, ticketId, { author, role, body, state });
    });
}

/** The lock a reply and a guest's "stop the link" share, so neither can pass the other between its check and write. */
const lockMessages = (s, ticketId) => lock(s, `help_messages:${ticketId}`);

/**
 * Inside a transaction that holds lockMessages: save the reply (once) and move updated_at. The ticket is read again
 * first, under the lock guest retention (server/tickets/retention.js) also takes and with the row itself locked, so a
 * ticket deleted after the caller's own read answers null, not a foreign-key error.
 */
async function append(s, ticketId, { author, role, body, state = null }) {
    if (!(await s.db.maybe('SELECT id FROM help_tickets WHERE id = $1 FOR UPDATE', [String(ticketId)]))) return null;
    // The same reply from the same person a moment ago is the one already saved (a double click on Send).
    const last = await s.db.maybe('SELECT author, body, created_at FROM help_messages WHERE ticket_id = $1 ORDER BY id DESC LIMIT 1', [ticketId]);
    if (last && last.author === author && last.body === body && last.created_at >= since(s)) return get(s, ticketId);
    const at = s.iso();
    await s.db.query(
        'INSERT INTO help_messages (id, ticket_id, author, role, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [s.newId('msg'), ticketId, author, role, body, at]);
    await s.db.query('UPDATE help_tickets SET updated_at = $2, state = $3 WHERE id = $1',
        [ticketId, at, role === 'person' ? 'open' : (state || 'waiting')]);
    return get(s, ticketId);
}

/** Staff set the state (open | waiting | solved). Returns the ticket, or null when it is gone. */
async function setState(s, ticketId, state) {
    const at = s.iso();
    await s.db.query('UPDATE help_tickets SET state = $2, updated_at = $3 WHERE id = $1', [ticketId, state, at]);
    return get(s, ticketId);
}

/**
 * Staff release a ticket from Probably spam, under the ticket's lock. Returns the ticket, or null when it is gone (the
 * 30-day expiry deleted it first): a release never reports a ticket that no longer exists. A release is a change of
 * the ticket and moves updated_at, the clock guest retention counts from: a ticket staff only now let through is not
 * deleted, nor its email erased, the next hour for the days it waited in Probably spam.
 */
async function release(s, ticketId) {
    return s.tx(async () => {
        await lockMessages(s, ticketId);
        const hit = await s.db.maybe('UPDATE help_tickets SET probably_spam_at = NULL, updated_at = $2 WHERE id = $1 RETURNING id', [String(ticketId), s.iso()]);
        return hit ? get(s, ticketId) : null;
    });
}

/**
 * Delete what has waited in Probably spam for longer than `ageMs`. One statement, so the age is read on each row as
 * it is deleted: a ticket staff released after any earlier look is not one of them, and a ticket goes with its
 * messages and alert receipts (ON DELETE CASCADE) or not at all. Returns how many went.
 */
async function expireSpam(s, ageMs) {
    const gone = await s.db.many('DELETE FROM help_tickets WHERE probably_spam_at < $1 RETURNING id',
        [new Date(s.now() - ageMs).toISOString()]);
    return gone.length;
}

module.exports = { create, get, listForRequester, listForStaff, staffCounts, replyStats, messages, addMessage, setState, release, expireSpam, lock, lockMessages, append, since, REPEAT_WINDOW_MS };
