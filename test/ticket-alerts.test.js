'use strict';

const assert = require('assert');
const { createAlerts } = require('../server/tickets/alerts');

// Delivery is retried safely, and only a reviewed staff answer mails an anon once.
(async () => {
    const now = Date.now();
    const rows = [
        { id: 'tkt_signed', message_id: 'msg_open', role: 'person', message_at: new Date(now - 25 * 3600000).toISOString(),
            state: 'open', requester: 'user:usr_person', subject: 'Account question' },
        { id: 'tkt_answered', message_id: 'msg_question', role: 'person', message_at: new Date(now - 3600000).toISOString(),
            state: 'waiting', requester: 'user:usr_person', subject: 'Another question' },
        { id: 'tkt_answered', message_id: 'msg_answer', role: 'staff', message_at: new Date(now - 1800000).toISOString(),
            state: 'waiting', requester: 'user:usr_person', subject: 'Another question' },
        { id: 'tkt_anon', message_id: 'msg_anon', role: 'person', message_at: new Date(now - 3600000).toISOString(),
            state: 'solved', requester: 'guest:gst_anon', subject: 'Anon question', guest_contact: 'anon@example.test', guest_form: 'form_anon' },
        { id: 'tkt_anon', message_id: 'msg_anon_answer', role: 'staff', message_at: new Date(now - 1800000).toISOString(),
            state: 'solved', requester: 'guest:gst_anon', subject: 'Anon question', guest_contact: 'anon@example.test', guest_form: 'form_anon' },
    ];
    const sent = [];
    const delivered = new Set();
    const db = {
        async many(sql) {
            if (sql.includes('FROM help_messages m JOIN help_tickets')) return rows;
            if (sql.includes('GROUP BY state')) return [{ state: 'open', n: '1' }];
            return [];
        },
        async maybe(sql, args) {
            if (sql.includes('FROM help_ticket_alerts')) return delivered.has(args.join('|')) ? { exists: true } : null;
            return { n: '1', oldest: rows[0].message_at };
        },
        async value() { return '0'; },
        async query(sql, args) {
            if (sql.includes('INSERT INTO help_ticket_alerts')) delivered.add(args.slice(0, 3).join('|'));
            if (sql.includes('guest_answer_notified_at')) rows.filter(row => row.id === args[0]).forEach(row => { row.guest_answer_notified_at = args[1]; });
        },
    };
    const fetchImpl = async (url, options = {}) => {
        if (url.endsWith('/oauth/token')) return { ok: true, json: async () => ({ access_token: 'local-test', expires_in: 300 }) };
        if (url.endsWith('/internal/help/staff')) return { ok: true, json: async () => ({ staff: [{ subject: 'usr_staff' }] }) };
        sent.push({ url, body: JSON.parse(options.body) });
        return { ok: true, json: async () => ({ ok: true }) };
    };
    const alerts = createAlerts({ config: { oauth: { clientId: 'help', clientSecret: 'local-test' },
        networkInternalUrl: 'http://network.test', aiInternalUrl: 'http://ai.test', baseUrl: 'https://openvibe.help' },
    s: { db, now: () => now, iso: () => new Date(now).toISOString() }, fetchImpl });
    await alerts.run();
    await alerts.run();
    const notifications = sent.filter(item => item.url.endsWith('/internal/notifications/upsert'));
    assert.strictEqual(notifications.length, 5);
    assert.strictEqual(notifications.filter(item => item.body.subject === 'usr_staff').length, 4);
    assert.strictEqual(notifications.filter(item => item.body.subject === 'usr_person').length, 1);
    assert.strictEqual(sent.filter(item => item.url.endsWith('/internal/help/guest-answer')).length, 1);
    assert.strictEqual(sent.filter(item => item.url.endsWith('/internal/help/queue')).length, 2);
    assert.ok(notifications.some(item => item.body.title.startsWith('Help still waiting:')));
    process.stdout.write('ticket alerts and anon answer delivery passed\n');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
