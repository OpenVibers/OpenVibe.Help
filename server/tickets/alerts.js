'use strict';

const { serviceAuth } = require('openvibe-contracts');
const store = require('./store');
const guest = require('./guest');

function createAlerts({ config, s, fetchImpl = globalThis.fetch, log = console }) {
    if (!config.oauth.clientSecret) return null;
    const base = String(config.networkInternalUrl).replace(/\/+$/, '');
    const tokens = serviceAuth.createTokenClient({ tokenUrl: `${base}/oauth/token`, clientId: config.oauth.clientId,
        clientSecret: config.oauth.clientSecret, audience: 'openvibe.network',
        scope: 'network.notifications.push network.staff.read', fetchImpl });
    const aiTokens = serviceAuth.createTokenClient({ tokenUrl: `${base}/oauth/token`, clientId: config.oauth.clientId,
        clientSecret: config.oauth.clientSecret, audience: 'openvibe.ai', scope: 'ai.run.create', fetchImpl });
    const call = async (method, path, body, auth = null) => {
        const response = await fetchImpl(`${base}${path}`, { method, headers: { Accept: 'application/json',
            ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth || await tokens.authHeaders()) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000) });
        if (!response.ok) throw new Error(`Network ${path}: ${response.status}`);
        return response.json();
    };
    const delivered = async (ticket, event, recipient) => Boolean(await s.db.maybe(
        'SELECT 1 FROM help_ticket_alerts WHERE ticket_id = $1 AND event_key = $2 AND recipient = $3', [ticket, event, recipient]));
    // The receipt of a ticket deleted while its push was on the way (guest retention, an account's deletion) has
    // nothing to belong to: it is not written, and that is not an error that stops the rest of the run.
    const mark = async (ticket, event, recipient) => {
        try {
            await s.db.query(
                `INSERT INTO help_ticket_alerts (ticket_id, event_key, recipient, delivered_at)
                 SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM help_tickets WHERE id = $1) ON CONFLICT DO NOTHING`,
                [ticket, event, recipient, s.iso()]);
        } catch (error) {
            if (error && error.code === '23503') return;
            throw error;
        }
    };
    /**
     * One push, once. run() walks a snapshot that may be older than a delete since (guest retention
     * server/tickets/retention.js runs beside it, as does an account's deletion), so the ticket is read again right
     * before the push, after the token is in hand: a ticket that is gone, or held as spam, is not announced.
     */
    const notify = async (ticket, event, recipient, title, message, url) => {
        if (await delivered(ticket, event, recipient)) return;
        const auth = await tokens.authHeaders();
        if (!(await s.db.maybe('SELECT 1 FROM help_tickets WHERE id = $1 AND probably_spam_at IS NULL', [ticket]))) return;
        await call('POST', '/internal/notifications/upsert', { key: `help:${event.toLowerCase()}`, subject: recipient,
            type: 'GENERIC', title, message, url, category: 'system', priority: 'critical' }, auth);
        await mark(ticket, event, recipient);
    };
    /**
     * The one email an anon gets when staff answer. Everything that allows it is read again under the ticket's lock,
     * the lock the person's Stop takes (guest.stop): the address is still there and was given under the form that
     * promises this email (guest_mail_consent_at; older addresses never get one), the link is not stopped, the ticket
     * is not held as spam, staff did answer, and no email went before. The receipt (guest_answer_notified_at) is
     * written in the same transaction, so a second answer, a second run or a run beside this one sends nothing. A
     * Stop that comes while the email is going out waits for it, and then nothing is sent again. Network answering 503
     * (not sent) rolls the receipt back for the next run; no answer at all keeps it: at most one email, never two.
     */
    const mailGuest = async (ticketId) => {
        const headers = await tokens.authHeaders();
        return s.tx(async () => {
            await store.lockMessages(s, ticketId);
            const row = await s.db.maybe(`SELECT t.subject, t.guest_contact, t.guest_form FROM help_tickets t
                WHERE t.id = $1 AND t.guest_contact IS NOT NULL AND t.guest_form IS NOT NULL AND t.guest_mail_consent_at IS NOT NULL
                  AND t.guest_stopped_at IS NULL AND t.guest_answer_notified_at IS NULL AND t.probably_spam_at IS NULL
                  AND EXISTS (SELECT 1 FROM help_messages m WHERE m.ticket_id = t.id AND m.role = 'staff')`, [ticketId]);
            if (!row) return false;
            await s.db.query('UPDATE help_tickets SET guest_answer_notified_at = $2 WHERE id = $1', [ticketId, s.iso()]);
            const key = guest.keyForHash(row.guest_form, config.oauth.clientSecret);
            let response;
            try {
                response = await fetchImpl(`${base}/internal/help/guest-answer`, { method: 'POST',
                    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
                    body: JSON.stringify({ to: row.guest_contact, subject: row.subject, url: `https://openvibe.help/t/${key}` }),
                    signal: AbortSignal.timeout(12000) });
            } catch (error) {
                log.warn('[Help alerts] the anon answer email may not have gone; it is not sent again', error.message);
                return true;
            }
            if (response.status === 503) throw new Error('Network /internal/help/guest-answer: 503, not sent');
            if (!response.ok) log.warn(`[Help alerts] Network /internal/help/guest-answer: ${response.status}; it is not sent again`);
            return true;
        });
    };
    const staff = async () => (await call('GET', '/internal/help/staff')).staff || [];
    const person = async (subject) => call('GET', `/internal/help/person/${encodeURIComponent(subject)}`);
    const suggest = async ({ subject, messages, articles, accountState }) => {
        const source = articles.map((item, index) => `${index + 1}. ${item.question}\n${item.answer}`).join('\n\n').slice(0, 12000);
        const conversation = messages.map((item) => `${item.role}: ${item.body}`).join('\n\n').slice(-12000);
        const response = await fetchImpl(`${config.aiInternalUrl}/api/v1/runs?wait=30000`, {
            method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(await aiTokens.authHeaders()) },
            body: JSON.stringify({ workflow: 'ai.complete', input: { messages: [
                { role: 'system', content: 'Write a concise support reply draft. Use only the supplied Help answers and account state as facts. If facts are missing, ask a clear question. Never claim an action was taken. The staff member must review and send it.' },
                { role: 'user', content: `Ticket: ${subject}\nAccount state: ${JSON.stringify(accountState || {})}\nHelp answers:\n${source}\nConversation:\n${conversation}` },
            ] } }), signal: AbortSignal.timeout(35000),
        });
        if (!response.ok) throw new Error(`AI draft: ${response.status}`);
        const data = await response.json();
        const output = data.run?.output;
        const answer = output?.choices?.[0]?.message?.content || output?.text;
        if (typeof answer !== 'string' || !answer.trim()) throw new Error('AI draft unavailable');
        return answer.trim().slice(0, 10000);
    };
    const run = async () => {
        const people = await staff();
        const rows = await s.db.many(`SELECT m.id AS message_id, m.role, m.created_at AS message_at,
            t.id, t.subject, t.requester, t.state, t.guest_contact, t.guest_form,
            t.guest_mail_consent_at, t.guest_stopped_at, t.guest_answer_notified_at
            FROM help_messages m JOIN help_tickets t ON t.id = m.ticket_id
            WHERE t.probably_spam_at IS NULL ORDER BY m.id`);
        const newest = new Map();
        for (const row of rows) {
            newest.set(row.id, row);
            if (row.role === 'person') {
                for (const member of people) await notify(row.id, `message:${row.message_id}`, member.subject,
                    `Help ticket: ${row.subject}`, 'A person wrote to OpenVibe support.', `${config.baseUrl}/tickets/${row.id}`);
            } else if (row.role === 'staff') {
                if (row.requester.startsWith('user:')) {
                    await notify(row.id, `answer:${row.message_id}`, row.requester.slice(5),
                        `Help answered: ${row.subject}`, 'Open your ticket to read the answer.', `${config.baseUrl}/tickets/${row.id}`);
                } else if (row.guest_contact && row.guest_mail_consent_at && !row.guest_stopped_at && !row.guest_answer_notified_at) {
                    // This snapshot only picks the candidates; mailGuest decides on what is true when it sends.
                    await mailGuest(row.id).catch((error) => log.warn('[Help alerts] anon answer email', error.message));
                }
            }
        }
        const dayMs = 24 * 60 * 60 * 1000;
        for (const row of newest.values()) {
            if (row.state !== 'open' || row.role !== 'person') continue;
            const days = Math.floor((s.now() - Date.parse(row.message_at)) / dayMs);
            if (days < 1) continue;
            for (const member of people) await notify(row.id, `reminder:${row.id}:${days}`, member.subject,
                `Help still waiting: ${row.subject}`, `This ticket has waited ${days} day${days === 1 ? '' : 's'} for an answer.`,
                `${config.baseUrl}/tickets/${row.id}`);
        }
        const counts = await store.staffCounts(s);
        const pending = await s.db.many(`SELECT t.id, t.subject, t.updated_at AS waiting_since
            FROM help_tickets t WHERE t.state = 'open' AND t.probably_spam_at IS NULL AND
            (SELECT m.role FROM help_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) = 'person'
            ORDER BY t.updated_at ASC, t.id ASC LIMIT 10`);
        await call('POST', '/internal/help/queue', { needs_reply: counts.needs_reply,
            oldest_waiting_at: counts.oldest_waiting_at, tickets: pending });
        await store.expireSpam(s, 30 * dayMs);
    };
    let active = false;
    let timer;
    const tick = () => { if (active) return; active = true; run().catch((error) => log.warn('[Help alerts]', error.message)).finally(() => { active = false; }); };
    return { call, person, suggest, run, start() { tick(); timer = setInterval(tick, 15000); timer.unref(); }, stop() { if (timer) clearInterval(timer); } };
}

module.exports = { createAlerts };
