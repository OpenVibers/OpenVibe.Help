'use strict';

/**
 * How long a ticket without an account (server/tickets/guest.js) and the email its guest gave are kept. Both are off
 * until the operator sets them (config.guest.keepDays / emailDays, HELP_GUEST_KEEP_DAYS / HELP_GUEST_EMAIL_DAYS);
 * off keeps everything as before. The clock is the ticket's updated_at: a reply from either side or a state change
 * starts it again, so a conversation still going on is never cut.
 *
 *   email    emailDays after the ticket last changed, the email (guest_contact) and its hash (guest_contact_hash) are
 *            set NULL. The ticket stays; the one answer email (server/tickets/alerts.js mailGuest) needs the address,
 *            so after this nothing is mailed.
 *   ticket   keepDays after the ticket last changed, the guest ticket is deleted with its messages and alert
 *            receipts (ON DELETE CASCADE). Its link then opens nothing, as a stopped one.
 *
 * Every row is rechecked under the ticket's lock (store.lockMessages, the lock a reply, staff's answer, the answer
 * email and Stop take) with its age read again in the same statement, so a reply that came after the candidate list
 * was read keeps the ticket, and two runs at once erase each row once. Signed-in people's tickets are never touched:
 * their account's deletion comes from OpenVibe.Events (server/identity/account-data.js).
 */
const store = require('./store');

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const BATCH = 200;
const GUEST = "requester LIKE 'guest:%'";

const cutoff = (s, days) => new Date(s.now() - days * DAY_MS).toISOString();

/** Walk the candidates in id order, BATCH at a time, and apply `one(id)` to each under the ticket's lock. */
async function each(s, where, args, one) {
    let after = '';
    let n = 0;
    for (;;) {
        const rows = await s.db.many(`SELECT id FROM help_tickets WHERE ${GUEST} AND ${where} AND id > $${args.length + 1} ORDER BY id LIMIT ${BATCH}`,
            [...args, after]);
        for (const { id } of rows) {
            n += await s.tx(async () => {
                await store.lockMessages(s, id);
                return (await one(id)) ? 1 : 0;
            });
        }
        if (rows.length < BATCH) return n;
        after = rows[rows.length - 1].id;
    }
}

/**
 * One pass. Answers { erased, deleted }: how many emails were erased and how many tickets deleted. A failed query
 * rejects; it never answers 0.
 */
async function expireGuests(s, { keepDays = 0, emailDays = 0 } = {}) {
    const out = { erased: 0, deleted: 0 };
    if (keepDays > 0) {
        const at = cutoff(s, keepDays);
        out.deleted = await each(s, 'updated_at < $1', [at], (id) => s.db.maybe(
            `DELETE FROM help_tickets WHERE id = $1 AND ${GUEST} AND updated_at < $2 RETURNING id`, [id, at]));
    }
    if (emailDays > 0) {
        const at = cutoff(s, emailDays);
        const has = '(guest_contact IS NOT NULL OR guest_contact_hash IS NOT NULL)';
        out.erased = await each(s, `updated_at < $1 AND ${has}`, [at], (id) => s.db.maybe(
            `UPDATE help_tickets SET guest_contact = NULL, guest_contact_hash = NULL
             WHERE id = $1 AND ${GUEST} AND updated_at < $2 AND ${has} RETURNING id`, [id, at]));
    }
    return out;
}

/**
 * The timer: a minute after start, then every hour; one pass at a time. Null when both are off. stop() clears the
 * timer and waits for a pass in flight, so the store is not closed under it.
 */
function startGuestRetention({ s, config, log = console, everyMs = HOUR_MS, firstMs = 60_000 }) {
    const { keepDays, emailDays } = config.guest;
    if (!(keepDays > 0) && !(emailDays > 0)) return null;
    let running = null;
    const tick = () => {
        if (running) return running;
        running = expireGuests(s, { keepDays, emailDays })
            .then((n) => { if (n.erased || n.deleted) log.log(`[Help retention] guest tickets: ${n.erased} emails erased, ${n.deleted} tickets deleted`); return n; })
            .catch((error) => { log.warn('[Help retention] guest tickets: this pass failed, the next one tries again', error.message); return null; })
            .finally(() => { running = null; });
        return running;
    };
    const first = setTimeout(tick, firstMs);
    const timer = setInterval(tick, everyMs);
    first.unref();
    timer.unref();
    return { tick, async stop() { clearTimeout(first); clearInterval(timer); if (running) await running; } };
}

module.exports = { expireGuests, startGuestRetention, DAY_MS };
