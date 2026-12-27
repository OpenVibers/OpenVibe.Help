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
    const call = async (method, path, body) => {
        const response = await fetchImpl(`${base}${path}`, { method, headers: { Accept: 'application/json',
            ...(body ? { 'Content-Type': 'application/json' } : {}), ...(await tokens.authHeaders()) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000) });
        if (!response.ok) throw new Error(`Network ${path}: ${response.status}`);
        return response.json();
    };
    const delivered = async (ticket, event, recipient) => Boolean(await s.db.maybe(
        'SELECT 1 FROM help_ticket_alerts WHERE ticket_id = $1 AND event_key = $2 AND recipient = $3', [ticket, event, recipient]));
    const mark = (ticket, event, recipient) => s.db.query(
        'INSERT INTO help_ticket_alerts (ticket_id, event_key, recipient, delivered_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [ticket, event, recipient, s.iso()]);
    const notify = async (ticket, event, recipient, title, message, url) => {
        if (await delivered(ticket, event, recipient)) return;
        await call('POST', '/internal/notifications/upsert', { key: `help:${event.toLowerCase()}`, subject: recipient,
            type: 'GENERIC', title, message, url, category: 'system', priority: 'critical' });
        await mark(ticket, event, recipient);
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
            t.guest_stopped_at, t.guest_answer_notified_at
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
                } else if (row.guest_contact && row.guest_form && !row.guest_stopped_at && !row.guest_answer_notified_at) {
                    const key = guest.keyForHash(row.guest_form, config.oauth.clientSecret);
                    await call('POST', '/internal/help/guest-answer', { to: row.guest_contact, subject: row.subject,
                        url: `https://openvibe.help/t/${key}` });
                    await s.db.query('UPDATE help_tickets SET guest_answer_notified_at = $2 WHERE id = $1 AND guest_answer_notified_at IS NULL',
                        [row.id, s.iso()]);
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
        const expired = await s.db.many('SELECT id FROM help_tickets WHERE probably_spam_at < $1',
            [new Date(s.now() - 30 * dayMs).toISOString()]);
        for (const row of expired) await s.tx(async () => {
            await s.db.query('DELETE FROM help_messages WHERE ticket_id = $1', [row.id]);
            await s.db.query('DELETE FROM help_tickets WHERE id = $1 AND probably_spam_at IS NOT NULL', [row.id]);
        });
    };
    let active = false;
    let timer;
    const tick = () => { if (active) return; active = true; run().catch((error) => log.warn('[Help alerts]', error.message)).finally(() => { active = false; }); };
    return { call, person, suggest, run, start() { tick(); timer = setInterval(tick, 15000); timer.unref(); }, stop() { if (timer) clearInterval(timer); } };
}

module.exports = { createAlerts };
