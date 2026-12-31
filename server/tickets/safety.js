'use strict';

/**
 * The "Safety" topic of a ticket (plan 110): when a person says a ticket is about safety, the ticket is also sent on to
 * OpenVibe.Network's POST /api/v1/me/reports as a site report, with the person's own Network token, so it lands in
 * the one review queue moderators read and in the public monthly counts. Help keeps the ticket either way: staff
 * answer the person in the ticket, and the report carries its id (help_ticket).
 *
 * Off unless HELP_SAFETY_REPORTS is on (config.safetyReports.enabled). The form and the API (http/pages.js,
 * http/api.js) both decide through validate() and send() here, so the two doors cannot disagree.
 *
 * help_tickets.safety_report records what happened, and nothing else is read as "sent":
 *   pending      the ticket is saved and the report is on its way (a crash mid-send leaves it here)
 *   sent         Network answered 201 or 200 with this ticket's own site report (its help_ticket is this ticket)
 *   not_sent     Network refused it, the token was missing, the session became someone else's, or Network kept an
 *                earlier open report of the person's about the site instead (one per person and site)
 *   unconfirmed  no answer in time (the body included), a 5xx, a broken connection, or a 2xx whose body could not be
 *                read: it may or may not have arrived
 */

const { pageLink } = require('./tickets');

// Network's reasons for a report (OpenVibe.Network server/identity/user-reports.js REASONS), in plain words.
const REASONS = [
    ['spam', 'Spam'],
    ['harassment', 'Harassment or bullying'],
    ['impersonation', 'Someone pretending to be someone else'],
    ['explicit', 'Sexual or explicit content'],
    ['scam', 'A scam'],
    ['other', 'Something else unsafe'],
];
const LABEL = new Map(REASONS);
// Network keeps at most 2000 characters of detail and takes a body of at most 16 kB.
const DETAIL_MAX = 2000;
const STATES = ['pending', 'sent', 'not_sent', 'unconfirmed'];
// What the owner may send again; pending is a send in flight (or one a stop cut short) and is left alone.
const RESENDABLE = ['not_sent', 'unconfirmed'];
// Network's cleanPageUrl refuses the whole filing over a page with a control character or of more than 500 characters.
const PAGE_MAX = 500;
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * The page as Network takes it, or null. Help keeps a tab or line break in page_url (tickets.cleanText), and the URL
 * parser drops those, so such a page goes as its parsed address; one that still does not fit is left out.
 */
function networkPage(pageUrl) {
    const href = pageLink(pageUrl);
    if (!href) return null;
    const typed = String(pageUrl).trim();
    if (!CONTROL.test(typed) && typed.length <= PAGE_MAX) return typed;
    return !CONTROL.test(href) && href.length <= PAGE_MAX ? href : null;
}

/** What the person said: no safety topic ({ reason: null }), a known reason with a site, or a problem. */
function validate({ reason, site }, { enabled }) {
    if (!enabled) return { ok: true, reason: null };
    // Text only: String() on a posted object ({"toString":1}) threw, and an array read as its first item.
    if (reason != null && typeof reason !== 'string') return { ok: false, code: 'ticket.invalid', detail: 'safety_reason: text, one of the reasons or empty' };
    const r = String(reason == null ? '' : reason).trim().toLowerCase();
    if (!r) return { ok: true, reason: null };
    if (!LABEL.has(r)) return { ok: false, code: 'ticket.invalid', detail: `safety_reason: one of ${REASONS.map(([k]) => k).join(', ')}, or leave it empty` };
    if (!site) return { ok: false, code: 'ticket.invalid', detail: 'site: a safety report is about one OpenVibe site, so pick the site where it happened' };
    return { ok: true, reason: r };
}

class Unauthorized extends Error { constructor() { super('Network answered 401'); this.status = 401; } }

function createSafetyReports({ config, fetchImpl = globalThis.fetch, log = console }) {
    const url = `${config.networkInternalUrl}/api/v1/me/reports`;
    const timeoutMs = config.safetyReports.timeoutMs;

    /** One POST as the person. Throws Unauthorized on 401 so the caller may refresh the session once. */
    async function post(token, row, { reason, body }) {
        if (!token) return 'not_sent';
        let res;
        try {
            res = await fetchImpl(url, {
                method: 'POST',
                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ site: row.site, reason, detail: String(body || '').slice(0, DETAIL_MAX), page_url: networkPage(row.page_url), help_ticket: row.id }),
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (err) {
            log.warn(`[safety] report for ${row.id} unconfirmed: ${err && err.name === 'TimeoutError' ? 'no answer in time' : 'connection failed'}`);
            return 'unconfirmed';
        }
        if (res.status === 401) throw new Unauthorized();
        const ok = res.status === 201 || res.status === 200;
        let out = null;
        try {
            out = await res.json();
        } catch (err) {
            // Network files before it answers 2xx: a body that timed out or broke leaves it unknown, not refused.
            if (ok) {
                log.warn(`[safety] report for ${row.id} unconfirmed: Network answered ${res.status} but ${err && err.name === 'TimeoutError' ? 'its body came too late' : 'its body could not be read'}`);
                return 'unconfirmed';
            }
        }
        const report = out && out.report;
        // 200 is also Network's "you already have an open report about this site": that one is kept, and this ticket's
        // reason, words and page are not, so only the report that names this ticket counts as sent.
        if (ok && report && report.kind === 'site' && report.site === row.site && report.help_ticket === row.id) return 'sent';
        log.warn(`[safety] report for ${row.id} ${res.status >= 500 ? 'unconfirmed' : 'not sent'}: Network answered ${res.status}`);
        return res.status >= 500 ? 'unconfirmed' : 'not_sent';
    }

    /**
     * Send a saved ticket's safety report and record the outcome. `as(fn)` runs fn(token) as the person (the session
     * refreshes once on 401); `who()` is the person acting right now, checked before each try, the retry included,
     * so a session that changed hands in between never files a report in the ticket owner's name.
     */
    async function attempt(row, { reason, body, as, who }) {
        try {
            return await as((token) => (who() === row.requester ? post(token, row, { reason, body }) : 'not_sent'));
        } catch (err) {
            return err && err.status === 401 ? 'not_sent' : 'unconfirmed';
        }
    }
    const record = (s, id, state) => s.db.query("UPDATE help_tickets SET safety_report = $2 WHERE id = $1 AND safety_report = 'pending'", [id, state]);

    async function send(s, row, opts) {
        const state = await attempt(row, opts);
        await record(s, row.id, state);
        return state;
    }

    /**
     * The ticket's owner sends a not_sent or unconfirmed report again (POST /tickets/:id/safety). The report goes in
     * the owner's name, so only their own session can send it: a staff token would file it as the staff member, and
     * Help keeps nobody else's session. One write claims the ticket (back to pending), so two clicks at once send
     * once and a ticket already sent, pending or erased sends nothing. Its reason, site, page and first words are read
     * again under that claim. A try that ends not_sent leaves the state it had: an unconfirmed report may have
     * arrived, and a refusal now does not prove the first try failed. Returns the state recorded, or null.
     */
    async function resend(s, id, { as, who }) {
        // The row is locked while it is read, so a second click waits here and then finds it pending.
        const row = await s.db.maybe(`UPDATE help_tickets t SET safety_report = 'pending'
            FROM (SELECT id, safety_report AS was FROM help_tickets WHERE id = $1 FOR UPDATE) o
            WHERE t.id = o.id AND t.safety_reason IS NOT NULL AND t.safety_report = ANY($2::text[])
            RETURNING t.id, t.requester, t.site, t.page_url, t.safety_reason, o.was`, [String(id), RESENDABLE]);
        if (!row) return null;
        const first = await s.db.maybe('SELECT body FROM help_messages WHERE ticket_id = $1 AND author = $2 ORDER BY id LIMIT 1', [row.id, row.requester]);
        const tried = await attempt(row, { reason: row.safety_reason, body: first ? first.body : '', as, who });
        const state = tried === 'not_sent' ? row.was : tried;
        await record(s, row.id, state);
        return state;
    }

    return { send, resend };
}

/** What the ticket page says about its safety report, or '' when the ticket has none. */
function describe(row) {
    if (!row || !row.safety_reason) return '';
    const what = LABEL.get(row.safety_reason) || row.safety_reason;
    if (row.safety_report === 'sent') return `Safety: ${what}. Sent to the people who review safety reports.`;
    if (row.safety_report === 'not_sent') return `Safety: ${what}. It was not sent to the safety review; support will read it here.`;
    return `Safety: ${what}. We could not confirm it reached the safety review; support will read it here.`;
}

/** May this ticket's report be sent again? Only a not_sent or unconfirmed one. */
const canResend = (row) => Boolean(row && row.safety_reason && RESENDABLE.includes(row.safety_report));

/** The safety part of a ticket in staff's queue, in a few words, or '' when the ticket has none. */
function brief(row) {
    if (!row || !row.safety_reason) return '';
    const what = LABEL.get(row.safety_reason) || row.safety_reason;
    const where = row.safety_report === 'sent' ? 'sent to review' : row.safety_report === 'not_sent' ? 'not sent' : 'not confirmed';
    return `Safety: ${what} · ${where}`;
}

module.exports = { REASONS, STATES, DETAIL_MAX, validate, createSafetyReports, describe, brief, canResend };
