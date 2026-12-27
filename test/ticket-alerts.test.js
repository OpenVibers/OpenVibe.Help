'use strict';
/**
 * Ticket alerts (server/tickets/alerts.js) on the real schema: staff hear of every person message once and get a
 * daily reminder, a signed-in person hears of an answer once, an anon who gave an address under the form that says
 * so gets one email when staff answer, and Probably spam expires after 30 days. Network is a stub that records what
 * would have been sent; nothing leaves the process.
 *
 * The races are run, not described: a Stop that commits after the run read its tickets, a release that commits
 * after the expiry looked, two answers in one snapshot, two runs at once, and a ticket written before this release.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const store = require('../server/tickets/store');
const guest = require('../server/tickets/guest');
const { createAlerts } = require('../server/tickets/alerts');

const SAME = { 'sec-fetch-site': 'same-origin' };
const DAY = 24 * 3600000;
const BODY = 'The page showed my name to strangers yesterday evening.';

(async () => {
    let clock = Date.parse('2026-12-23T12:00:00Z');
    const t = await boot({ env: { HELP_GUEST_TICKETS: 'on' }, now: () => clock });
    const s = t.ctx.s;
    const ada = t.network.addUser('ada', { role: 'admin' });
    const sent = [];
    let mailFails = null; // 'unsent': Network answers 503 (not sent); 'silent': no answer at all (it may have gone)
    const fetchImpl = async (url, options = {}) => {
        if (url.endsWith('/internal/help/guest-answer') && mailFails) {
            const how = mailFails;
            mailFails = null;
            sent.push({ url, body: JSON.parse(options.body), failed: how });
            if (how === 'silent') throw new Error('The operation was aborted due to timeout');
            return { ok: false, status: 503, json: async () => ({ sent: false }) };
        }
        if (url.endsWith('/oauth/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'local-test', expires_in: 300 }) };
        if (url.endsWith('/internal/help/staff')) return { ok: true, status: 200, json: async () => ({ staff: [{ subject: 'usr_staff' }] }) };
        sent.push({ url, body: JSON.parse(options.body) });
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    // An alerts runner over the real store; `db` and `tx` may be wrapped to put another request between two steps.
    const runner = ({ db = s.db, tx = s.tx } = {}) => createAlerts({ config: t.config, s: { ...s, db, tx }, fetchImpl, log: { warn() {} } });
    const mailsTo = (to) => sent.filter((item) => item.url.endsWith('/internal/help/guest-answer') && item.body.to === to);
    const noticesFor = (id) => sent.filter((item) => item.url.endsWith('/internal/notifications/upsert') && item.body.url.endsWith(`/tickets/${id}`));
    const tick = () => { clock += 1000; };
    const anon = async (contact, extra = {}) => {
        tick();
        const out = await guest.create(s, { form: guest.newFormId(), subject: 'A question about my account settings', body: BODY,
            contact, perHour: 1000, secret: t.config.oauth.clientSecret, ...extra });
        assert.strictEqual(out.status, 'new');
        return { id: out.row.id, key: out.key };
    };
    const answer = async (id, body = 'We took it down.') => { tick(); await store.addMessage(s, id, { author: 'user:usr_staff', role: 'staff', body }); };

    await check('staff hear of each person message once, a signed-in person of an answer once, and a daily reminder', async () => {
        const signed = await store.create(s, { requester: 'user:usr_person', site: '', subject: 'Account question', body: BODY });
        tick();
        const answered = await store.create(s, { requester: 'user:usr_person', site: '', subject: 'Another question', body: `${BODY} Again.` });
        await answer(answered.id);
        clock += DAY + 3600000;
        await runner().run();
        await runner().run();
        assert.strictEqual(noticesFor(signed.id).length, 2, 'the message and one reminder');
        assert.ok(noticesFor(signed.id).some((item) => item.body.title.startsWith('Help still waiting:')));
        assert.deepStrictEqual(noticesFor(answered.id).map((item) => item.body.subject).sort(), ['usr_person', 'usr_staff']);
        assert.strictEqual(sent.filter((item) => item.url.endsWith('/internal/help/queue')).length, 2);
    });

    await check('guest-delivery-snapshot: two answers, or two runs at once, mail an anon once; none without an address or after Stop', async () => {
        const two = await anon('two@example.test');
        await answer(two.id, 'First answer.');
        await answer(two.id, 'Second answer.');
        const other = await anon('other@example.test');
        await answer(other.id);
        const none = await anon(null);
        await answer(none.id);
        const stopped = await anon('stopped@example.test');
        assert.ok(await guest.stop(s, stopped.key, stopped.id));
        await answer(stopped.id);
        await Promise.all([runner().run(), runner().run()]);
        await runner().run();
        assert.strictEqual(mailsTo('two@example.test').length, 1, 'two answers in one snapshot and two runs at once: one email');
        assert.strictEqual(mailsTo('other@example.test').length, 1, 'each ticket its own one email');
        assert.strictEqual(mailsTo('stopped@example.test').length, 0);
        assert.strictEqual(sent.filter((item) => item.url.endsWith('/internal/help/guest-answer') && item.body.to == null).length, 0);
        const [mail] = mailsTo('other@example.test');
        assert.strictEqual(mail.body.url, `https://openvibe.help/t/${other.key}`, 'the link in it is the one the person was shown');
    });

    await check('guest-delivery-snapshot: a Stop that commits after the run read its tickets sends nothing', async () => {
        const late = await anon('late@example.test');
        await answer(late.id);
        const db = Object.create(s.db);
        db.many = async (sql, args) => {
            const rows = await s.db.many(sql, args);
            if (sql.includes('FROM help_messages m JOIN help_tickets')) assert.ok(await guest.stop(s, late.key, late.id));
            return rows;
        };
        await runner({ db }).run();
        await runner().run();
        assert.strictEqual(mailsTo('late@example.test').length, 0);
        const row = await s.db.maybe('SELECT guest_contact, guest_stopped_at FROM help_tickets WHERE id = $1', [late.id]);
        assert.strictEqual(row.guest_contact, null);
        assert.ok(row.guest_stopped_at);
    });

    await check('a 503 (not sent) is tried again on the next run; an email with no answer is never sent twice', async () => {
        const unsent = await anon('unsent@example.test');
        await answer(unsent.id);
        mailFails = 'unsent';
        await runner().run();
        await runner().run();
        assert.deepStrictEqual(mailsTo('unsent@example.test').map((item) => item.failed || 'sent'), ['unsent', 'sent']);
        const silent = await anon('silent@example.test');
        await answer(silent.id);
        mailFails = 'silent';
        await runner().run();
        await runner().run();
        assert.deepStrictEqual(mailsTo('silent@example.test').map((item) => item.failed || 'sent'), ['silent']);
    });

    await check('an address given before these emails began (no consent marker) is never mailed', async () => {
        tick();
        const id = s.newId('tkt');
        // A row as the release before this one wrote it: migrations/0007's columns only.
        await s.db.query(`INSERT INTO help_tickets (id, requester, site, subject, state, page_url, guest_key, guest_form, guest_contact, created_at, updated_at)
            VALUES ($1, $2, '', 'Older question', 'open', NULL, $3, $4, 'older@example.test', $5, $5)`,
        [id, `guest:${s.newId('gst')}`, 'a'.repeat(64), 'b'.repeat(64), s.iso()]);
        await s.db.query('INSERT INTO help_messages (id, ticket_id, author, role, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
            [s.newId('msg'), id, 'guest:x', 'person', BODY, s.iso()]);
        await answer(id);
        await runner().run();
        assert.strictEqual(mailsTo('older@example.test').length, 0);
    });

    await check('release-during-expiry: a ticket staff release after the expiry looked keeps every message', async () => {
        const kept = await anon(null, { trap: 'filled by bot' });
        const gone = await anon(null, { trap: 'filled by bot' });
        for (const id of [kept.id, gone.id]) { tick(); await store.addMessage(s, id, { author: 'guest:x', role: 'person', body: 'More words here.' }); }
        await s.db.query('UPDATE help_tickets SET probably_spam_at = $1 WHERE id IN ($2, $3)', [new Date(clock - 31 * DAY).toISOString(), kept.id, gone.id]);
        let looked = false;
        let released = null;
        const release = async () => {
            if (released) return;
            released = await t.get(`/tickets/${kept.id}/release`, { as: ada, method: 'POST', headers: SAME });
        };
        const db = Object.create(s.db);
        db.many = async (sql, args) => {
            if (/^\s*DELETE/i.test(sql)) await release();
            const rows = await s.db.many(sql, args);
            if (/probably_spam_at\s*</.test(sql)) looked = true;
            return rows;
        };
        db.query = async (sql, args) => { if (/^\s*DELETE/i.test(sql)) await release(); return s.db.query(sql, args); };
        const tx = async (fn) => { if (looked) await release(); return s.tx(fn); };
        await runner({ db, tx }).run();
        assert.strictEqual(released?.status, 303, 'the release went through');
        const count = (id) => s.db.value('SELECT count(*) FROM help_messages WHERE ticket_id = $1', [id]).then(Number);
        assert.ok(await store.get(s, kept.id), 'the released ticket stays');
        assert.strictEqual(await count(kept.id), 2, 'with both its messages');
        assert.strictEqual(await store.get(s, gone.id), null, 'the other one expired');
        assert.strictEqual(await count(gone.id), 0);
        const late = await t.get(`/tickets/${gone.id}/release`, { as: ada, method: 'POST', headers: SAME });
        assert.strictEqual(late.status, 404, 'releasing a ticket the expiry already deleted says it is gone');
    });

    await t.close();
    done();
})().catch((error) => { console.error(error); process.exit(1); });
