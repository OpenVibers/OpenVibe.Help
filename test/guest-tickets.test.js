'use strict';
/**
 * A ticket without an account (server/tickets/guest.js, HELP_GUEST_TICKETS): off by default; when on, a stranger
 * sends the form, is shown a private link once, reads the answer and writes back through it, and can stop it. A
 * wrong link opens nothing, a resent form opens no second ticket, floods get 429 (per address and for every guest
 * together), and staff see the ticket in the same queue marked "guest".
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const store = require('../server/tickets/store');
const guest = require('../server/tickets/guest');

const SAME = { 'sec-fetch-site': 'same-origin' };
const ON = { HELP_GUEST_TICKETS: 'on' };
const LINK = /https:\/\/openvibe\.help\/t\/([A-Za-z0-9_-]{43})/;
const cookieOf = (res) => ((res.headers.get('set-cookie') || '').match(/help_guest=([^;]*)/) || [])[1];
const formIdOf = (text) => (text.match(/name="form" value="([^"]+)"/) || [])[1];
const fields = (form, extra = {}) => ({ form, subject: 'I will not sign in', message: 'Your site showed my name to strangers.', site: '', page_url: '', contact: '', ...extra });

(async () => {
    let clock = Date.parse('2026-12-23T12:00:00Z');
    const t = await boot({ env: ON, now: () => clock });
    const ada = t.network.addUser('ada', { role: 'admin' });
    const send = (body, headers = SAME) => t.get('/tickets/guest', { form: body, headers });
    const freshForm = async () => formIdOf((await t.get('/tickets/new')).text);
    const guestRows = () => t.ctx.s.db.many("SELECT * FROM help_tickets WHERE requester LIKE 'guest:%' ORDER BY id");

    await check('off by default: no form, and a post opens nothing', async () => {
        const off = await boot();
        const page = await off.get('/tickets/new');
        assert.strictEqual(page.status, 401);
        assert.ok(!page.text.includes('/tickets/guest'), 'no guest form while the switch is off');
        const post = await off.get('/tickets/guest', { form: fields(guest.newFormId()), headers: SAME });
        assert.strictEqual(post.status, 404);
        assert.strictEqual(Number(await off.ctx.s.db.value('SELECT count(*) FROM help_tickets')), 0);
        await off.close();
    });

    let key = null; let id = null;
    await check('the whole way as a stranger: send, keep the link, read the answer, write back', async () => {
        const page = await t.get('/tickets/new');
        assert.strictEqual(page.status, 200, page.text);
        assert.ok(page.text.includes('Send it without an account'));
        const form = formIdOf(page.text);
        assert.ok(guest.isFormId(form), 'the form carries its one-time id');
        const sent = await send(fields(form, { contact: 'me@example.org' }));
        assert.strictEqual(sent.status, 201, sent.text);
        key = (sent.text.match(LINK) || [])[1];
        assert.ok(key, 'the link is shown');
        assert.ok(sent.text.includes('shown only this once'));
        assert.strictEqual(cookieOf(sent), key, 'this browser keeps it too');
        assert.match(sent.headers.get('set-cookie'), /HttpOnly/i);
        assert.strictEqual(sent.headers.get('referrer-policy'), 'no-referrer');
        const dump = await t.dbDump();
        assert.ok(!dump.includes(key), 'only the key\'s hash is stored');
        [{ id }] = await guestRows();

        // Another browser, with only the link.
        const opened = await t.get(`/t/${key}`);
        assert.strictEqual(opened.status, 303);
        assert.strictEqual(opened.headers.get('location'), `/guest/${id}`, 'the address keeps the id, not the key');
        const cookie = `help_guest=${cookieOf(opened)}`;
        const read = await t.get(`/guest/${id}`, { cookie });
        assert.strictEqual(read.status, 200);
        assert.ok(read.text.includes('Your site showed my name to strangers.'));
        assert.ok(!read.text.includes(key), 'the page never shows the key again');
        assert.ok(read.text.includes('/css/ticket.css?v='), 'the guest ticket page does not load the conversation stylesheet');

        // Staff: the same queue, marked guest, with the email given; staff answer as on any ticket.
        const queue = await t.get('/staff', { as: ada });
        assert.match(queue.text, /Anon <code>gst_/);
        const staffPage = await t.get(`/tickets/${id}`, { as: ada });
        assert.ok(staffPage.text.includes('me@example.org'));
        const api = (await t.get('/api/v1/staff/tickets?state=all', { as: ada })).json();
        assert.strictEqual(api.tickets[0].requester.type, 'guest');
        assert.ok(!JSON.stringify(api).includes('me@example.org'), 'the email stays off the API');
        clock += 1000;
        assert.strictEqual((await t.get(`/tickets/${id}`, { as: ada, form: { message: 'We took it down.' }, headers: SAME })).status, 303);

        const answered = await t.get(`/guest/${id}`, { cookie });
        assert.ok(answered.text.includes('OpenVibe support') && answered.text.includes('We took it down.'));
        clock += 1000;
        const back = await t.get(`/guest/${id}`, { cookie, form: { message: 'Thank you.' }, headers: SAME });
        assert.strictEqual(back.status, 303);
        const msgs = await store.messages(t.ctx.s, id);
        assert.deepStrictEqual(msgs.map((m) => m.role), ['person', 'staff', 'person']);
    });

    await check('a trap submission waits in Probably spam until staff releases it', async () => {
        const subject = 'A question about the site settings';
        const sent = await send(fields(await freshForm(), { subject, company: 'filled by bot' }));
        assert.strictEqual(sent.status, 201);
        const rows = await guestRows();
        const held = rows.find((row) => row.subject === subject);
        assert.ok(held?.probably_spam_at);
        assert.ok(!(await t.get('/staff', { as: ada })).text.includes(subject));
        assert.ok((await t.get('/staff?state=spam', { as: ada })).text.includes(subject));
        const released = await t.get(`/tickets/${held.id}/release`, { as: ada, method: 'POST', headers: SAME });
        assert.strictEqual(released.status, 303);
        assert.ok((await t.get('/staff', { as: ada })).text.includes(subject));
    });

    await check('a wrong link opens nothing', async () => {
        const wrong = `${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}`;
        assert.strictEqual((await t.get(`/t/${wrong}`)).headers.get('location'), '/guest/none');
        assert.strictEqual((await t.get(`/t/${key.slice(0, 20)}`)).headers.get('location'), '/guest/none');
        assert.strictEqual((await t.get('/guest/none')).status, 404);
        assert.strictEqual((await t.get(`/t/${wrong}`)).headers.get('set-cookie'), null, 'no cookie for a wrong link');
        assert.strictEqual((await t.get(`/guest/${id}`)).status, 404, 'no cookie, no ticket');
        assert.strictEqual((await t.get(`/guest/${id}`, { cookie: `help_guest=${wrong}` })).status, 404);
        assert.strictEqual((await t.get(`/guest/${id}`, { cookie: `help_guest=${wrong}`, form: { message: 'x' }, headers: SAME })).status, 404);
        const cross = await t.get(`/guest/${id}`, { cookie: `help_guest=${key}`, form: { message: 'from elsewhere' }, headers: { 'sec-fetch-site': 'cross-site' } });
        assert.strictEqual(cross.status, 403, 'another site cannot write through the cookie');
        const crossNew = await send(fields(await freshForm()), { 'sec-fetch-site': 'cross-site' });
        assert.strictEqual(crossNew.status, 403);
    });

    await check('another ticket\'s link does not open this one', async () => {
        const other = await send(fields(await freshForm(), { subject: 'Another one' }));
        const otherKey = other.text.match(LINK)[1];
        assert.strictEqual((await t.get(`/guest/${id}`, { cookie: `help_guest=${otherKey}` })).status, 404);
        assert.strictEqual((await t.get(`/guest/${id}`, { cookie: `help_guest=${otherKey}`, form: { message: 'not mine' }, headers: SAME })).status, 404);
        assert.strictEqual((await t.get(`/guest/${id}/stop`, { cookie: `help_guest=${otherKey}`, form: { stop: "1" }, headers: SAME })).status, 404);
    });

    await check('sent twice: one ticket, the same link; later the form shows no link and opens none', async () => {
        const form = await freshForm();
        const before = (await guestRows()).length;
        const [a, b] = await Promise.all([send(fields(form, { subject: 'Double click' })), send(fields(form, { subject: 'Double click' }))]);
        assert.deepStrictEqual([a.status, b.status], [201, 201]);
        assert.strictEqual(a.text.match(LINK)[1], b.text.match(LINK)[1], 'whichever answer arrives shows the working link');
        assert.strictEqual((await guestRows()).length, before + 1);
        clock += store.REPEAT_WINDOW_MS + 1000;
        const late = await send(fields(form, { subject: 'Double click' }));
        assert.strictEqual(late.status, 200);
        assert.ok(!LINK.test(late.text), 'the link is not shown a second time');
        assert.ok(late.text.includes('already sent'));
        assert.strictEqual((await guestRows()).length, before + 1);
    });

    await check('stop the link: it opens nothing, the email is erased, a reply racing it is refused or lands first', async () => {
        const cookie = `help_guest=${key}`;
        const [replied, stopped] = await Promise.all([
            t.get(`/guest/${id}`, { cookie, form: { message: 'Racing the stop.' }, headers: SAME }),
            t.get(`/guest/${id}/stop`, { cookie, form: { stop: "1" }, headers: SAME }),
        ]);
        assert.strictEqual(stopped.status, 200);
        assert.match(stopped.headers.get('set-cookie'), /help_guest=;/);
        const saved = (await store.messages(t.ctx.s, id)).some((m) => m.body === 'Racing the stop.');
        assert.strictEqual(replied.status, saved ? 303 : 404, 'a refused reply says so, a saved one went in before the stop');
        assert.strictEqual((await t.get(`/t/${key}`)).headers.get('location'), '/guest/none');
        assert.strictEqual((await t.get(`/guest/${id}`, { cookie })).status, 404);
        assert.strictEqual((await t.get(`/guest/${id}`, { cookie, form: { message: 'after the stop' }, headers: SAME })).status, 404);
        assert.strictEqual((await t.get(`/guest/${id}/stop`, { cookie, form: { stop: "1" }, headers: SAME })).status, 200, 'stopping twice is stopping once');
        const row = await t.ctx.s.db.maybe('SELECT guest_contact, guest_stopped_at FROM help_tickets WHERE id = $1', [id]);
        assert.strictEqual(row.guest_contact, null);
        assert.ok(row.guest_stopped_at);
        assert.strictEqual((await t.get(`/tickets/${id}`, { as: ada })).status, 200, 'staff keep the conversation');
    });

    await check('a ticket from before this change has no link that opens it', async () => {
        const kim = t.network.addUser('kim');
        const old = await store.create(t.ctx.s, { requester: `user:${kim.subject}`, site: '', subject: 'Old', body: 'From an account.' });
        assert.strictEqual(await guest.stop(t.ctx.s, key, old.id), false);
        assert.strictEqual((await t.get(`/guest/${old.id}`, { cookie: `help_guest=${key}` })).status, 404);
    });

    await check('a count that failed is not "none yet": nothing is saved', async () => {
        const db = t.ctx.s.db;
        const real = db.value;
        db.value = async () => { throw new Error('connection lost'); };
        const before = (await guestRows()).length;
        try {
            const res = await send(fields(await freshForm(), { subject: 'While the database is down' }));
            assert.strictEqual(res.status, 500);
            assert.ok(!LINK.test(res.text));
        } finally { db.value = real; }
        assert.strictEqual((await guestRows()).length, before);
    });

    await check('the hour\'s count and the insert happen under one lock for every guest (PostgreSQL runs two at once)', async () => {
        const seen = [];
        const rec = (ret) => async (text) => { seen.push(String(text).trim().split(/\s+/).slice(0, 2).join(' ')); return ret; };
        const fake = { now: () => clock, iso: () => new Date(clock).toISOString(), newId: (p) => `${p}_X`, tx: (fn) => fn(),
            db: { query: rec({ rows: [] }), maybe: rec(null), value: rec(0), many: rec([]) } };
        await guest.create(fake, { form: guest.newFormId(), subject: 's', body: 'b', perHour: 5 });
        const lockAt = seen.findIndex((q) => q.startsWith('SELECT pg_advisory_xact_lock'));
        const countAt = seen.findIndex((q) => q.startsWith('SELECT count'));
        const insertAt = seen.findIndex((q) => q.startsWith('INSERT INTO'));
        assert.ok(lockAt >= 0 && lockAt < countAt && countAt < insertAt, seen.join(' | '));
    });

    await check('a flood from every address together: the hour\'s number, also when they arrive at once', async () => {
        let now = Date.parse('2026-12-23T12:00:00Z');
        const capped = await boot({ env: { ...ON, HELP_GUEST_TICKETS_HOUR: '3' }, now: () => now });
        const formOf = async () => formIdOf((await capped.get('/tickets/new')).text);
        const post = async (subject) => capped.get('/tickets/guest', { form: fields(await formOf(), { subject }), headers: SAME });
        assert.strictEqual((await post('one')).status, 201);
        const burst = await Promise.all(['two', 'three', 'four', 'five'].map(post));
        assert.deepStrictEqual(burst.map((r) => r.status).sort(), [201, 201, 429, 429]);
        assert.strictEqual(Number(await capped.ctx.s.db.value('SELECT count(*) FROM help_tickets')), 3, 'never past the number');
        now += 60 * 60 * 1000 + 1000;
        assert.strictEqual((await post('an hour later')).status, 201);
        await capped.close();
    });

    await check('a flood from one address: two a minute, then 429; guessing links: twenty a minute, then 429', async () => {
        let now = Date.parse('2026-12-23T12:00:00Z');
        const tl = await boot({ env: ON, callerLimits: true, limitsNow: () => now });
        const formOf = async () => formIdOf((await tl.get('/tickets/new')).text);
        const post = async () => tl.get('/tickets/guest', { form: fields(await formOf(), { subject: `s${Math.random()}` }), headers: SAME });
        assert.strictEqual((await post()).status, 201);
        assert.strictEqual((await post()).status, 201);
        const over = await post();
        assert.strictEqual(over.status, 429);
        assert.ok(over.headers.get('retry-after'));
        assert.strictEqual(Number(await tl.ctx.s.db.value('SELECT count(*) FROM help_tickets')), 2);
        const guesses = [];
        for (let i = 0; i < 21; i++) guesses.push((await tl.get(`/t/${guest.newFormId()}${'x'.repeat(21)}`)).headers.get('location'));
        assert.deepStrictEqual([...new Set(guesses.slice(0, 20))], ['/guest/none']);
        assert.match(guesses[20], /^\/guest\/busy\?after=\d+$/);
        const busy = await tl.get(guesses[20]);
        assert.strictEqual(busy.status, 429);
        assert.ok(busy.headers.get('retry-after'));
        now += 61_000;
        assert.strictEqual((await post()).status, 201, 'the next minute is open again');
        await tl.close();
    });

    await check('no page is ever rendered at a link\'s own address, so Sign in cannot carry its key to /auth/ (and its log)', async () => {
        // The navbar's Sign in and its silent sign-in send location to /auth/login?next=…: a page at /t/<key> would
        // hand them the key. A link mistyped by one character is all but one character of the key.
        let now = Date.parse('2026-12-23T12:00:00Z');
        const tl = await boot({ env: ON, callerLimits: true, limitsNow: () => now });
        const sent = await tl.get('/tickets/guest', { form: fields(formIdOf((await tl.get('/tickets/new')).text)), headers: SAME });
        const real = sent.text.match(LINK)[1];
        const typo = `${real.slice(0, -1)}${real.endsWith('A') ? 'B' : 'A'}`;
        const carries = (res) => res.text.includes(real.slice(0, 30)) || String(res.headers.get('location') || '').includes(real.slice(0, 30));
        for (const path of [`/t/${typo}`, `/t/${real.slice(0, 42)}`, `/t/${real}/more`]) {
            const res = await tl.get(path);
            assert.strictEqual(res.status, 303, `${path}: a redirect, not a page`);
            assert.ok(!carries(res), `${path}: nothing of the key in the answer`);
            assert.strictEqual(res.headers.get('cache-control'), 'no-store');
        }
        const answers = [];
        for (let i = 0; i < 21; i++) answers.push(await tl.get(`/t/${real}`));
        const refused = answers[20];
        assert.strictEqual(refused.status, 303, 'over the budget: a redirect too');
        assert.ok(!carries(refused) && !refused.headers.get('set-cookie'), 'the refusal carries no key and sets no cookie');
        assert.strictEqual(refused.headers.get('referrer-policy'), 'no-referrer');
        const busy = await tl.get(refused.headers.get('location'));
        assert.strictEqual(busy.status, 429);
        assert.ok(!carries(busy));
        now += 61_000;
        assert.match((await tl.get(`/t/${real}`)).headers.get('location'), /^\/guest\/tkt_/, 'the next minute the link opens its ticket again');
        await tl.close();
    });

    await t.close();
    done();
})();
