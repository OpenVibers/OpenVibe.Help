'use strict';
/**
 * How long a ticket without an account and its email are kept (server/tickets/retention.js, HELP_GUEST_KEEP_DAYS /
 * HELP_GUEST_EMAIL_DAYS): off by default; when set, the email and its hash are erased, then the ticket with its
 * messages is deleted, counted from the ticket's last change. Signed-in tickets are never touched, a reply that comes
 * in while a pass runs keeps its ticket, two passes at once delete once, and a failed pass is a failure, not zero.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const config = require('../server/config');
const store = require('../server/tickets/store');
const guest = require('../server/tickets/guest');
const { expireGuests, startGuestRetention, DAY_MS } = require('../server/tickets/retention');
const { createAlerts } = require('../server/tickets/alerts');

const SAME = { 'sec-fetch-site': 'same-origin' };
const formIdOf = (text) => (text.match(/name="form" value="([^"]+)"/) || [])[1];
const cookieOf = (res) => ((res.headers.get('set-cookie') || '').match(/help_guest=([^;]*)/) || [])[1];
const KEEP = { keepDays: 90, emailDays: 30 };

(async () => {
    await check('the times are off unless set to a whole number of days from 1 to 3650', async () => {
        assert.deepStrictEqual([config.load({}).guest.keepDays, config.load({}).guest.emailDays], [0, 0]);
        const set = config.load({ HELP_GUEST_KEEP_DAYS: ' 90 ', HELP_GUEST_EMAIL_DAYS: '30' }).guest;
        assert.deepStrictEqual([set.keepDays, set.emailDays], [90, 30]);
        for (const bad of ['abc', '-1', '0', '3.5', '99999', '3651', '1e3', ''])
            assert.strictEqual(config.load({ HELP_GUEST_KEEP_DAYS: bad }).guest.keepDays, 0, `"${bad}" is off`);
    });

    await check('off: the form promises no time, no timer starts, and ten years on nothing is erased', async () => {
        let clock = Date.parse('2026-12-01T00:00:00Z');
        const t = await boot({ env: { HELP_GUEST_TICKETS: 'on' }, now: () => clock });
        const page = await t.get('/tickets/new');
        assert.ok(formIdOf(page.text), 'the guest form is there');
        assert.ok(!/We delete the ticket|We erase it/.test(page.text));
        assert.strictEqual(startGuestRetention({ s: t.ctx.s, config: t.config }), null);
        await guest.create(t.ctx.s, { form: guest.newFormId(), subject: 'Old', body: 'Kept as before.', contact: 'old@example.org', perHour: 60 });
        clock += 3650 * DAY_MS;
        assert.deepStrictEqual(await expireGuests(t.ctx.s, { keepDays: t.config.guest.keepDays, emailDays: t.config.guest.emailDays }), { erased: 0, deleted: 0 });
        assert.strictEqual(await t.ctx.s.db.value('SELECT guest_contact FROM help_tickets'), 'old@example.org');
        await t.close();
    });

    let clock = Date.parse('2026-12-01T00:00:00Z');
    const t = await boot({ env: { HELP_GUEST_TICKETS: 'on', HELP_GUEST_KEEP_DAYS: '90', HELP_GUEST_EMAIL_DAYS: '30' }, now: () => clock });
    const s = t.ctx.s;
    const ada = t.network.addUser('ada', { role: 'admin' });
    const row = (id) => s.db.maybe('SELECT guest_contact, guest_contact_hash FROM help_tickets WHERE id = $1', [id]);
    const day = (n) => { clock = Date.parse('2026-12-01T00:00:00Z') + n * DAY_MS; };
    const open = async (key) => {
        const hop = await t.get(`/t/${key}`);
        return hop.headers.get('location') === '/guest/none' ? null : t.get(hop.headers.get('location'), { cookie: `help_guest=${cookieOf(hop)}` });
    };
    const send = (subject, contact) => guest.create(s, { form: guest.newFormId(), subject, body: `About ${subject}, at length.`, contact, perHour: 60 });

    const a = await send('Ann', 'ann@example.org');
    const b = await send('Bo', 'bo@example.org');
    const signedIn = await store.create(s, { requester: 'user:usr_kim', site: '', subject: 'Mine', body: 'From an account.' });

    await check('set: the form says how long, in plain words, where the email is given', async () => {
        const page = await t.get('/tickets/new');
        assert.ok(page.text.includes('We delete the ticket 90 days after it last changes.'), page.text);
        assert.ok(page.text.includes('We erase it 30 days after the ticket last changes.'));
        const same = await boot({ env: { HELP_GUEST_TICKETS: 'on', HELP_GUEST_KEEP_DAYS: '30', HELP_GUEST_EMAIL_DAYS: '60' } });
        assert.ok(!(await same.get('/tickets/new')).text.includes('We erase it'), 'an email kept as long as the ticket goes with it');
        await same.close();
    });

    await check('before the time nothing goes; after it the email and its hash are erased and the ticket stays', async () => {
        day(29);
        assert.deepStrictEqual(await expireGuests(s, KEEP), { erased: 0, deleted: 0 });
        assert.ok(await guest.reply(s, b.key, b.row.id, 'Still there?'), 'Bo writes back on day 29');
        day(31);
        assert.deepStrictEqual(await expireGuests(s, KEEP), { erased: 1, deleted: 0 });
        assert.deepStrictEqual(await row(a.row.id), { guest_contact: null, guest_contact_hash: null });
        assert.strictEqual((await row(b.row.id)).guest_contact, 'bo@example.org', 'a reply started the time again');
        const page = await open(a.key);
        assert.strictEqual(page.status, 200, 'the link still opens the ticket');
        assert.ok(!page.text.includes('ann@example.org'));
        assert.ok(!(await t.get(`/tickets/${a.row.id}`, { as: ada })).text.includes('ann@example.org'), 'staff no longer see it');
        assert.deepStrictEqual(await expireGuests(s, KEEP), { erased: 0, deleted: 0 }, 'a second pass erases nothing twice');
    });

    await check('after the ticket time the ticket and its messages are deleted, and its link opens nothing', async () => {
        day(40);
        assert.strictEqual((await t.get(`/tickets/${a.row.id}`, { as: ada, form: { message: 'Fixed now.' }, headers: SAME })).status, 303);
        day(125);
        // Two passes at once: each ticket goes once.
        const [one, two] = await Promise.all([expireGuests(s, KEEP), expireGuests(s, KEEP)]);
        assert.strictEqual(one.deleted + two.deleted, 1, 'only Bo (day 29) is past 90 days; Ann was answered on day 40');
        assert.strictEqual(await store.get(s, b.row.id), null);
        assert.strictEqual(Number(await s.db.value('SELECT count(*) FROM help_messages WHERE ticket_id = $1', [b.row.id])), 0);
        assert.strictEqual(await open(b.key), null);
        assert.ok(await store.get(s, a.row.id), 'Ann\'s answered ticket stays');
        assert.ok(await store.get(s, signedIn.id), 'a signed-in ticket is never touched by guest retention');
    });

    await check('a reply that comes after the list was read keeps its ticket', async () => {
        day(200);
        // The pass reads its candidates, then Ann writes back before it reaches her ticket.
        const db = Object.create(s.db);
        let hook = async () => { assert.ok(await guest.reply(s, a.key, a.row.id, 'One more thing.')); };
        db.many = async (...args) => { const rows = await s.db.many(...args); if (hook) { const h = hook; hook = null; await h(); } return rows; };
        assert.deepStrictEqual(await expireGuests({ ...s, db }, KEEP), { erased: 0, deleted: 0 });
        assert.ok(await store.get(s, a.row.id), 'the reply won');
    });

    await check('a failed pass rejects (never "nothing to do"), and the timer says so and tries again', async () => {
        const broken = { ...s, db: Object.assign(Object.create(s.db), { many: async () => { throw new Error('db down'); } }) };
        await assert.rejects(expireGuests(broken, KEEP), /db down/);
        const warned = [];
        const timer = startGuestRetention({ s: broken, config: t.config, log: { log() {}, warn: (...m) => warned.push(m.join(' ')) }, firstMs: 1e9 });
        assert.strictEqual(await timer.tick(), null);
        assert.match(warned.join('\n'), /this pass failed, the next one tries again db down/);
        await timer.stop();
    });

    await check('a ticket staff release from Probably spam starts its time again: it is not deleted, nor its email erased, the next hour', async () => {
        day(300);
        const held = await guest.create(s, { form: guest.newFormId(), subject: 'Held', body: 'About Held, at length.', contact: 'held@example.org', perHour: 60, trap: 'x' });
        day(310);
        assert.strictEqual((await t.get(`/tickets/${held.row.id}/release`, { as: ada, method: 'POST', headers: SAME })).status, 303);
        clock += 60 * 60 * 1000;
        // Seven and three days, both shorter than the ten it waited in Probably spam (which deletes at thirty).
        await expireGuests(s, { keepDays: 7, emailDays: 3 });
        assert.ok(await store.get(s, held.row.id), 'the released ticket stays');
        assert.strictEqual((await row(held.row.id)).guest_contact, 'held@example.org', 'staff can still answer, and the answer email still goes');
        day(314);
        await expireGuests(s, { keepDays: 7, emailDays: 3 });
        assert.deepStrictEqual(await row(held.row.id), { guest_contact: null, guest_contact_hash: null }, 'three days after the release');
    });

    await check('a staff answer or state change that comes just after the pass deleted the ticket is 404, not an error', async () => {
        const bearer = t.network.userToken(ada);
        // The write read the ticket, then the pass deleted it before the write took the ticket's lock.
        const racing = async (write, on) => {
            day(400);
            const gone = await send('Gone', 'gone@example.org');
            day(500);
            const tx = s.tx;
            const [q, maybe] = [s.db.query, s.db.maybe];
            const restore = () => { s.tx = tx; s.db.query = q; s.db.maybe = maybe; };
            const pass = async () => { restore(); await expireGuests(s, KEEP); assert.strictEqual(await store.get(s, gone.row.id), null); };
            if (on === 'tx') s.tx = async (fn) => { await pass(); return tx(fn); };
            else for (const m of ['query', 'maybe']) {
                const orig = s.db[m];
                s.db[m] = async function (sql, args) { if (/^UPDATE help_tickets SET state/.test(sql)) await pass(); return orig.call(this, sql, args); };
            }
            try { return { res: await write(gone.row.id), id: gone.row.id }; } finally { restore(); }
        };
        const api = await racing((id) => t.get(`/api/v1/tickets/${id}/messages`, { bearer, json: { message: 'Here is the answer.' } }), 'tx');
        assert.strictEqual(api.res.status, 404, api.res.text);
        assert.strictEqual(api.res.json().code, 'ticket.not_found');
        assert.strictEqual(Number(await s.db.value('SELECT count(*) FROM help_messages WHERE ticket_id = $1', [api.id])), 0);
        const pageReply = await racing((id) => t.get(`/tickets/${id}`, { as: ada, form: { message: 'Here is the answer.' }, headers: SAME }), 'tx');
        assert.strictEqual(pageReply.res.status, 404, pageReply.res.text.slice(0, 300));
        assert.match(pageReply.res.text, /No such ticket/);
        const state = await racing((id) => t.get(`/api/v1/tickets/${id}/state`, { bearer, json: { state: 'solved' } }), 'q');
        assert.strictEqual(state.res.status, 404, state.res.text);
        assert.strictEqual(state.res.json().code, 'ticket.not_found');
        assert.strictEqual(await store.get(s, state.id), null);
    });

    await check('a ticket the pass deletes while staff alerts run is not announced, and the run still finishes', async () => {
        // Network as a stub that records what would have been sent; `onPush` runs while a push is on the way.
        const sent = [];
        let onPush = null;
        const fetchImpl = async (url, options = {}) => {
            if (url.endsWith('/oauth/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'local-test', expires_in: 300 }) };
            if (url.endsWith('/internal/help/staff')) return { ok: true, status: 200, json: async () => ({ staff: [{ subject: 'usr_staff' }] }) };
            sent.push({ url, body: JSON.parse(options.body) });
            if (onPush && url.endsWith('/internal/notifications/upsert')) { const h = onPush; onPush = null; await h(); }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        };
        const pushesFor = (id) => sent.filter((x) => x.url.endsWith('/internal/notifications/upsert') && x.body.url.endsWith(`/tickets/${id}`));
        const queued = () => sent.filter((x) => x.url.endsWith('/internal/help/queue')).length;
        // `between`: the pass runs after run() read its snapshot, before any push ("snapshot") or during the push ("push").
        const race = async (between) => {
            day(600);
            const waiting = await send(`Waiting ${between}`, null);
            await createAlerts({ config: t.config, s, fetchImpl, log: { warn() {} } }).run();
            clock += 90 * DAY_MS + 60 * 60 * 1000;   // its daily reminder and its deletion are now both due
            sent.length = 0;
            const pass = async () => { await expireGuests(s, KEEP); assert.strictEqual(await store.get(s, waiting.row.id), null); };
            const db = Object.create(s.db);
            let hooked = false;
            db.many = async (...args) => {
                const rows = await s.db.many(...args);
                if (!hooked && /FROM help_messages m JOIN help_tickets t/.test(args[0])) { hooked = true; if (between === 'snapshot') await pass(); }
                return rows;
            };
            if (between === 'push') onPush = pass;
            await createAlerts({ config: t.config, s: { ...s, db }, fetchImpl, log: { warn() {} } }).run();
            assert.ok(hooked, 'the pass ran inside the alerts run');
            assert.strictEqual(queued(), 1, 'the run reached the queue post: a deleted ticket does not stop it');
            assert.strictEqual(Number(await s.db.value('SELECT count(*) FROM help_ticket_alerts WHERE ticket_id = $1', [waiting.row.id])), 0);
            return pushesFor(waiting.row.id).length;
        };
        assert.strictEqual(await race('snapshot'), 0, 'no reminder goes out for a ticket that is already gone');
        assert.strictEqual(await race('push'), 1, 'deleted while its push was on the way: that one push, and nothing after');
    });

    await t.close();
    done();
})();
