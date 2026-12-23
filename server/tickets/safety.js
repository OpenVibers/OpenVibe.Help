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
 *   sent         Network answered 201 or 200 with a site report about this site
 *   not_sent     Network refused it, the token was missing, or the session became someone else's
 *   unconfirmed  no answer in time, a 5xx, or a broken connection: it may or may not have arrived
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

/** What the person said: no safety topic ({ reason: null }), a known reason with a site, or a problem. */
function validate({ reason, site }, { enabled }) {
    const r = String(reason == null ? '' : reason).trim().toLowerCase();
    if (!enabled || !r) return { ok: true, reason: null };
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
        const page = pageLink(row.page_url);
        let res;
        try {
            res = await fetchImpl(url, {
                method: 'POST',
                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ site: row.site, reason, detail: String(body || '').slice(0, DETAIL_MAX), page_url: page ? row.page_url : null, help_ticket: row.id }),
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (err) {
            log.warn(`[safety] report for ${row.id} unconfirmed: ${err && err.name === 'TimeoutError' ? 'no answer in time' : 'connection failed'}`);
            return 'unconfirmed';
        }
        if (res.status === 401) throw new Unauthorized();
        let out = null;
        try { out = await res.json(); } catch { out = null; }
        const report = out && out.report;
        if ((res.status === 201 || res.status === 200) && report && report.kind === 'site' && report.site === row.site) return 'sent';
        log.warn(`[safety] report for ${row.id} ${res.status >= 500 ? 'unconfirmed' : 'not sent'}: Network answered ${res.status}`);
        return res.status >= 500 ? 'unconfirmed' : 'not_sent';
    }

    /**
     * Send a saved ticket's safety report and record the outcome. `as(fn)` runs fn(token) as the person (the session
     * refreshes once on 401); `who()` is the person acting right now, checked before each try, the retry included,
     * so a session that changed hands in between never files a report in the ticket owner's name.
     */
    async function send(s, row, { reason, body, as, who }) {
        let state;
        try {
            state = await as((token) => (who() === row.requester ? post(token, row, { reason, body }) : 'not_sent'));
        } catch (err) {
            state = err && err.status === 401 ? 'not_sent' : 'unconfirmed';
        }
        await s.db.query("UPDATE help_tickets SET safety_report = $2 WHERE id = $1 AND safety_report = 'pending'", [row.id, state]);
        return state;
    }

    return { send };
}

/** What the ticket page says about its safety report, or '' when the ticket has none. */
function describe(row) {
    if (!row || !row.safety_reason) return '';
    const what = LABEL.get(row.safety_reason) || row.safety_reason;
    if (row.safety_report === 'sent') return `Safety: ${what}. Sent to the people who review safety reports.`;
    if (row.safety_report === 'not_sent') return `Safety: ${what}. It was not sent to the safety review; support will read it here.`;
    return `Safety: ${what}. We could not confirm it reached the safety review; support will read it here.`;
}

module.exports = { REASONS, STATES, DETAIL_MAX, validate, createSafetyReports, describe };
