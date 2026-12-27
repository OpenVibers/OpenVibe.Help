'use strict';
/**
 * Support tickets end to end, through the API and through the pages' plain forms: a signed-in person opens one and
 * it is a single conversation (migrations/0002_tickets.sql); only they (and staff) can read it; anyone else gets
 * 404; anonymous is refused; a write made with the session cookie must come from openvibe.help itself; staff read
 * the queue and set the state; bodies are escaped and capped at 10 000 characters; opening tickets is limited per
 * caller. Tokens are never in a response, and a page URL is stored as text and never fetched.
 */
const assert = require('assert');
const { signJwt } = require('./helpers/mocks');
const { boot, check, done } = require('./helpers/boot');
const store = require('../server/tickets/store');

const SAME = { 'sec-fetch-site': 'same-origin' };
const TKT = /^tkt_[0-9A-HJKMNP-TV-Z]{26}$/;
const SUBJECT = 'Nothing happens when I press Go Live';

(async () => {
    const t = await boot();
    const kim = t.network.addUser('kim');
    const lee = t.network.addUser('lee');
    const ada = t.network.addUser('ada', { role: 'admin' });
    const gil = t.network.addUser('gil', { role: 'global_mod' });
    const sam = t.network.addUser('sam', { role: 'streamer' });

    const create = (body, o = {}) => t.get('/api/v1/tickets', { as: o.as || kim, json: body, headers: { ...SAME, ...(o.headers || {}) } });
    /** Every write from this site: the session cookie is only accepted for a same-origin request. */
    const write = (path, body, o = {}) => t.get(path, { as: o.as || kim, json: body || {}, headers: { ...SAME, ...(o.headers || {}) } });
    const ticket = { subject: SUBJECT, message: 'I press Go Live on OpenVibe.Live and nothing happens.', site: 'openvibe.live', page_url: 'https://openvibe.live/broadcast' };
    let id = null;

    await check('the chat-removal topic prefills an archive removal request and explains the review', async () => {
        const page = await t.get('/tickets/new?topic=chat-removal', { as: kim });
        assert.strictEqual(page.status, 200, page.text);
        assert.ok(page.text.includes('Remove a message from the public chat archive'), 'prefilled subject');
        assert.ok(page.text.includes('Message link or quote:'), 'prefilled message asks for the message');
        assert.ok(page.text.includes('Every request is reviewed by a person'), 'explains staff review');
        assert.ok(page.text.includes('Private chat, DMs and messages already removed never appear in the archive'), 'states what is never archived');
        const anon = await t.get('/tickets/new?topic=chat-removal');
        assert.strictEqual(anon.status, 401);
        assert.match(anon.text, /topic(=|%3D)chat-removal/, 'sign-in keeps the topic');
        const alias = await t.get('/help/new?topic=chat-removal&site=openvibe.chat');
        assert.strictEqual(alias.status, 302);
        assert.match(alias.headers.get('location'), /^\/tickets\/new\?.*topic=chat-removal/);
        assert.match(alias.headers.get('location'), /site=openvibe\.chat/);
        const bad = await t.get('/tickets/new?topic=something-else', { as: kim });
        assert.ok(!bad.text.includes('Message link or quote:'), 'unknown topic does not prefill');
    });
    await check('ticket URLs normalize case and trailing slashes, and invalid fields drop separately', async () => {
        const page = 'https://openvibe.chat/logs/rooms/team/general/2026-12-17';
        const upper = await t.get(`/TICKETS/NEW/?site=openvibe.chat&page=${encodeURIComponent(page)}&topic=chat-removal`, { as: kim });
        assert.strictEqual(upper.status, 200, upper.text);
        assert.ok(upper.text.includes(`value="${page}"`), 'uppercase/trailing ticket route keeps the valid page');
        assert.ok(upper.text.includes('Message link or quote:'), 'uppercase/trailing ticket route keeps the valid topic');
        const alias = await t.get(`/Help/New/?site=WWW.OpenVibe.Chat&page=${encodeURIComponent(page)}&topic=CHAT-REMOVAL`);
        assert.strictEqual(alias.status, 302, alias.text);
        const loc = alias.headers.get('location');
        assert.ok(loc.startsWith('/tickets/new?'), `alias normalizes to /tickets/new (${loc})`);
        assert.ok(loc.includes('site=openvibe.chat') && loc.includes('topic=chat-removal'), 'normalized fields kept');
        assert.ok(decodeURIComponent(loc).includes(page), 'page kept');
        const bad = await t.get('/tickets/new?site=not-a-site&page=' + encodeURIComponent(page) + '&topic=nope', { as: kim });
        assert.strictEqual(bad.status, 200, bad.text);
        assert.ok(bad.text.includes(`value="${page}"`), 'bad site and topic keep the page');
        assert.ok(!bad.text.includes('Message link or quote:'), 'bad topic dropped');
        const badPage = await t.get('/tickets/new?site=openvibe.chat&page=javascript%3Aalert(1)&topic=chat-removal', { as: kim });
        assert.ok(badPage.text.includes('Message link or quote:'), 'bad page keeps site and topic');
        assert.ok(!badPage.text.includes('javascript:alert'), 'bad page dropped');
        const anonUpper = await t.get('/TICKETS/NEW/?site=openvibe.chat&page=' + encodeURIComponent(page) + '&topic=chat-removal');
        assert.strictEqual(anonUpper.status, 401);
        const m = anonUpper.text.match(/href="(\/auth\/login\?next=[^"]+)"/);
        assert.ok(m, 'sign-in link present');
        const next = new URL(m[1].replace(/&amp;/g, '&'), 'https://openvibe.help').searchParams.get('next');
        assert.ok(next && next.startsWith('/tickets/new?'), `sign-in return is canonical /tickets/new (${next})`);
        assert.ok(decodeURIComponent(next).includes(page) && decodeURIComponent(next).includes('topic=chat-removal'), 'return keeps the valid prefill');
    });

    await check('ticket pages bake the navbar return URLs and resync them after Boost, Back and Forward', async () => {
        const page = 'https://openvibe.chat/' + '😀'.repeat(238) + 'x'.repeat(500 - 'https://openvibe.chat/'.length - 476);
        const anon = await t.get(`/tickets/new?site=openvibe.chat&page=${encodeURIComponent(page)}&topic=chat-removal`);
        const m = anon.text.match(/data-ov-nav-return="([^"]+)"/);
        assert.ok(m, 'main carries the baked nav return');
        const navReturn = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
        for (const key of ['loginUrl', 'logoutUrl', 'silentLogin']) {
            assert.ok(typeof navReturn[key] === 'string' && navReturn[key].includes('/auth/'), `${key} rendered`);
            assert.ok(!navReturn[key].includes('{path}') && !navReturn[key].includes('{url}'), `${key} is fixed, not a template`);
            assert.ok(decodeURIComponent(navReturn[key]).includes('prefill='), `${key} keeps the compact ticket return`);
        }
        assert.ok(anon.text.includes('ov:boost:load') && anon.text.includes('pageshow'), 'Boost swaps and Back/Forward resync the navbar');
        assert.ok(anon.text.includes('OpenVibeNavbar.init'), 'fixed options survive the swap');
        assert.ok(anon.text.includes('data-ov-nav-return'), 'layout carries the return attr');
        const home = await t.get('/');
        assert.ok(home.text.includes('/auth/login?next={path}') || /loginUrl[^}]*\/auth\/login\?next=\{path\}/.test(home.text), 'non-ticket pages keep the {path} template');
    });

    await check('direct form, alias and every OAuth entry drop only the ambiguous prefill field', async () => {
        const good = { site: 'openvibe.chat', page: 'https://openvibe.chat/archive/example', topic: 'chat-removal' };
        const other = { site: 'openvibe.live', page: 'https://openvibe.chat/archive/another', topic: 'other-topic' };
        const routes = ['/tickets/new', '/TICKETS/NEW/', '/Help/New/'];
        const aliases = (field, value) => [
            [[field, value], [field, other[field]]], // repeated, distinct values
            [[field, value], [field, value]],        // repeated, identical values are still ambiguous
            [[field + '[]', value]],                 // array
            [[field + '[0]', value], [field + '[7]', other[field]]], // indexed
            [[field, value], [field + '[0]', other[field]]],        // mixed scalar and array
        ];
        const normalized = (path) => Object.fromEntries(new URL(path, 'https://openvibe.help').searchParams);
        const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
        const authNext = (path) => new URL(path, 'https://openvibe.help').searchParams.get('next');
        const decodeAttr = (v) => v.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        for (const route of routes) {
            // One disposable service per route keeps each OAuth matrix within the real per-client limit.
            const local = await boot();
            const member = local.network.addUser('prefill-member');
            try {
                for (const [field, value] of Object.entries(good)) {
                    for (const invalid of aliases(field, value)) {
                        const expected = Object.fromEntries(Object.entries(good).filter(([k]) => k !== field));
                        const raw = route + '?' + new URLSearchParams([...Object.entries(expected), ...invalid]);
                        const prefix = route + ' ' + field + ' ' + JSON.stringify(invalid.map(([key]) => key));
                        const ordinary = await local.get(raw, { as: member });
                        const alias = route.startsWith('/Help');
                        const formPath = alias ? ordinary.headers.get('location') : raw;
                        if (alias) {
                            assert.equal(ordinary.status, 302, prefix);
                            assert.deepEqual(normalized(formPath), expected, prefix);
                        }
                        const form = alias ? await local.get(formPath, { as: member }) : ordinary;
                        assert.equal(form.status, 200, prefix);
                        assert.equal(form.text.includes(`name="site" value="${good.site}" checked`), field !== 'site', prefix);
                        assert.equal(form.text.includes(`value="${good.page}"`), field !== 'page', prefix);
                        assert.equal(form.text.includes('Message link or quote:'), field !== 'topic', prefix);
                        const guest = await local.get(formPath);
                        assert.equal(guest.status, 401, prefix);
                        const links = JSON.parse(decodeAttr(guest.text.match(/data-ov-nav-return="([^"]+)"/)[1]));
                        const noscript = decodeAttr(guest.text.match(/<noscript><div class="account-bar"[^>]*><a href="([^"]+)"/)[1]);
                        for (const href of [links.loginUrl, links.silentLogin, noscript]) {
                            assert.deepEqual(normalized(authNext(href)), expected, prefix);
                        }
                        assert.deepEqual(normalized(authNext(links.logoutUrl)), expected, prefix);
                        const fullPage = 'https://openvibe.help' + raw;
                        for (const href of [
                            '/auth/login?next=' + encodeURIComponent(raw),
                            '/AUTH/LOGIN/?silent=1&next=' + encodeURIComponent(fullPage),
                        ]) {
                            const login = await local.get(href);
                            assert.equal(login.status, 302, prefix);
                            const auth = new URL(login.headers.get('location'));
                            const code = local.network.issueCode(member, auth.searchParams.get('code_challenge'));
                            const cb = await local.get('/auth/callback?' + new URLSearchParams({ code, state: auth.searchParams.get('state') }),
                                { cookie: cookieOf(login) });
                            assert.equal(cb.status, 302, prefix);
                            assert.deepEqual(normalized(cb.headers.get('location')), expected, prefix);
                        }
                    }
                }
            } finally {
                await local.close();
            }
        }
    });

    await check('sign-in returns to a prefilled chat-removal form with a long message URL', async () => {
        const base = 'https://openvibe.chat/logs/rooms/team/general/2026-12-17?m=';
        const page = base + 'a'.repeat(437 - base.length);
        const anon = await t.get(`/tickets/new?site=openvibe.chat&page=${encodeURIComponent(page)}&topic=chat-removal`);
        assert.strictEqual(anon.status, 401, anon.text);
        const m = anon.text.match(/href="(\/auth\/login\?next=[^"]+)"/);
        assert.ok(m, 'sign-in link present');
        const loginPath = m[1].replace(/&amp;/g, '&');
        const next = new URL(loginPath, 'https://openvibe.help').searchParams.get('next');
        assert.ok(next && next.length > 500, `return URL survives past 500 characters (${next && next.length})`);
        assert.ok(next.includes('chat-removal') && next.includes('site=openvibe.chat'));
        const login = await t.get(loginPath);
        assert.strictEqual(login.status, 302, login.text);
        const loc = new URL(login.headers.get('location'));
        const flowCookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
        const code = t.network.issueCode(kim, loc.searchParams.get('code_challenge'));
        const cb = await t.get(`/auth/callback?code=${code}&state=${loc.searchParams.get('state')}`, { cookie: flowCookie });
        assert.strictEqual(cb.status, 302, cb.text);
        const back = cb.headers.get('location');
        assert.ok(back && back.startsWith('/tickets/new?'), `lands back on the form (${back})`);
        const qs = new URL(back, 'https://openvibe.help').searchParams;
        assert.strictEqual(qs.get('topic'), 'chat-removal');
        assert.strictEqual(qs.get('site'), 'openvibe.chat');
        assert.strictEqual(qs.get('page'), page);
        const session = cb.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
        const form = await t.get(back, { cookie: session });
        assert.strictEqual(form.status, 200, form.text);
        assert.ok(form.text.includes('Message link or quote:'), 'prefilled chat-removal message');
        assert.ok(form.text.includes(`value="${page}"`), 'prefilled page URL kept');
    });

    await check('every accepted page URL survives prefill, sign-in and submission with or without the topic', async () => {
        const intl = (n) => {
            const base = 'https://openvibe.chat/logs/';
            const unit = '测试路径/';
            let s = base;
            while (s.length + unit.length <= n) s += unit;
            return s + 'a'.repeat(Math.max(0, n - s.length));
        };
        const p119 = intl(119);
        const p199 = intl(199);
        const p500 = 'https://openvibe.chat/' + '😀'.repeat(238) + 'x'.repeat(500 - 'https://openvibe.chat/'.length - 476);
        assert.equal(p119.length, 119); assert.equal(p199.length, 199); assert.equal(p500.length, 500);
        const signInAndSubmit = async (page, topic) => {
            const params = { site: 'openvibe.chat', page, ...(topic ? { topic } : {}) };
            const anon = await t.get(`/tickets/new?${new URLSearchParams(params)}`);
            assert.strictEqual(anon.status, 401, anon.text);
            const m = anon.text.match(/href="(\/auth\/login\?next=[^"]+)"/);
            assert.ok(m, 'sign-in link present');
            const loginPath = m[1].replace(/&amp;/g, '&');
            const next = new URL(loginPath, 'https://openvibe.help').searchParams.get('next');
            assert.ok(next && next.startsWith('/tickets/new?'), 'sign-in keeps a form return path');
            assert.ok(next.length <= 4096, `return path fits (${next.length})`);
            const login = await t.get(loginPath);
            assert.strictEqual(login.status, 302, login.text);
            const loc = new URL(login.headers.get('location'));
            const flowCookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
            const code = t.network.issueCode(kim, loc.searchParams.get('code_challenge'));
            const cb = await t.get(`/auth/callback?code=${code}&state=${loc.searchParams.get('state')}`, { cookie: flowCookie });
            assert.strictEqual(cb.status, 302, cb.text);
            const back = cb.headers.get('location');
            assert.ok(back && back.startsWith('/tickets/new?'), `lands back on the form (${back})`);
            const session = cb.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
            const form = await t.get(back, { cookie: session });
            assert.strictEqual(form.status, 200, form.text);
            assert.ok(form.text.includes(`value="${page}"`), 'prefilled page URL kept verbatim');
            if (topic) assert.ok(form.text.includes('Message link or quote:'), 'prefilled chat-removal message');
            const made = await t.get('/tickets', { cookie: session, form: { site: 'openvibe.chat', subject: `Link ${page.length}`, message: 'From the form', page_url: page }, headers: SAME });
            assert.strictEqual(made.status, 303, made.text);
            const ticketPage = await t.get(made.headers.get('location'), { cookie: session });
            assert.strictEqual(ticketPage.status, 200, ticketPage.text);
            assert.ok(ticketPage.text.includes(page), 'submitted page URL stored');
        };
        for (const page of [p119, p199, p500]) for (const topic of [null, 'chat-removal']) await signInAndSubmit(page, topic);
    });

    await check('navbar, noscript and quiet sign-in share the compact return path and fit real OAuth cookies', async () => {
        const intl = (n) => {
            const base = 'https://openvibe.chat/logs/';
            const unit = '测试路径/';
            let s = base;
            while (s.length + unit.length <= n) s += unit;
            return s + 'a'.repeat(Math.max(0, n - s.length));
        };
        const p350 = intl(350);
        const p500 = 'https://openvibe.chat/' + '😀'.repeat(238) + 'x'.repeat(500 - 'https://openvibe.chat/'.length - 476);
        for (const page of [p350, p500]) for (const topic of [null, 'chat-removal']) {
            const params = { site: 'openvibe.chat', page, ...(topic ? { topic } : {}) };
            const anon = await t.get(`/tickets/new?${new URLSearchParams(params)}`);
            assert.strictEqual(anon.status, 401, anon.text);
            const urls = [...new Set(anon.text.match(/\/auth\/login\?[^"'\s<]+/g) || [])];
            assert.ok(urls.length >= 2 && urls.some((u) => u.includes('silent=1')), `navbar, noscript and quiet sign-in links render (${urls.length})`);
            for (const raw of urls) {
                const next = new URL(raw.replace(/&amp;/g, '&'), 'https://openvibe.help').searchParams.get('next');
                assert.ok(next && next.length <= 4096, `login next fits (${next && next.length})`);
                assert.ok(next.startsWith('/tickets/new?prefill='), `login uses the compact prefill (${next})`);
            }
            const rawPath = `/tickets/new?${new URLSearchParams(params)}`;
            const login = await t.get(`/auth/login?next=${encodeURIComponent(rawPath)}`);
            assert.strictEqual(login.status, 302, login.text);
            const flowCookies = login.headers.getSetCookie();
            assert.ok(flowCookies.length > 0 && flowCookies.every((c) => c.length <= 4096), 'flow cookie fits Chrome limit');
            const loc = new URL(login.headers.get('location'));
            const flowCookie = flowCookies.map((c) => c.split(';')[0]).join('; ');
            const code = t.network.issueCode(kim, loc.searchParams.get('code_challenge'));
            const cb = await t.get(`/auth/callback?code=${code}&state=${loc.searchParams.get('state')}`, { cookie: flowCookie });
            assert.strictEqual(cb.status, 302, cb.text);
            const back = cb.headers.get('location');
            assert.ok(back && back.startsWith('/tickets/new?prefill='), `callback returns the compact form path (${back})`);
            const session = cb.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
            const form = await t.get(back, { cookie: session });
            assert.strictEqual(form.status, 200, form.text);
            assert.ok(form.text.includes(`value="${page}"`), 'the long page URL survives all sign-in entries');
        }
    });

    await check('a signed-in person opens a ticket; its description is the first message of one conversation', async () => {
        const r = await create(ticket);
        assert.strictEqual(r.status, 201, r.text);
        const made = r.json();
        assert.match(made.id, TKT);
        id = made.id;
        assert.strictEqual(r.headers.get('location'), `/api/v1/tickets/${id}`);
        assert.strictEqual(made.state, 'open');
        assert.strictEqual(made.site, 'openvibe.live');
        assert.strictEqual(made.page_url, 'https://openvibe.live/broadcast');
        assert.strictEqual(made.requester.type, 'user');
        assert.ok(!('messages' in made), 'the create answer stays small');
        const got = (await t.get(`/api/v1/tickets/${id}`, { as: kim })).json();
        assert.strictEqual(got.subject, SUBJECT);
        assert.strictEqual(got.messages.length, 1, 'a ticket is never empty');
        assert.strictEqual(got.messages[0].role, 'person');
        assert.strictEqual(got.messages[0].body, ticket.message);
        assert.strictEqual(got.messages[0].author.type, 'user');
    });

    await check('a ticket is private: another person gets 404, staff may read it', async () => {
        assert.strictEqual((await t.get(`/api/v1/tickets/${id}`, { as: lee })).status, 404);
        assert.strictEqual((await t.get(`/api/v1/tickets/${id}`, { as: lee })).json().code, 'ticket.not_found');
        assert.strictEqual((await t.get(`/api/v1/tickets/${id}`, { as: ada })).status, 200, 'an admin reads it');
        assert.strictEqual((await t.get(`/api/v1/tickets/${id}`, { as: gil })).status, 200, 'a global mod reads it');
        const deep = (await t.get('/api/v1/tickets?limit=100', { as: lee })).json();
        assert.ok(!deep.tickets.some((x) => x.id === id), "lee's list carries kim's ticket");
        const mine = (await t.get('/api/v1/tickets', { as: kim })).json();
        assert.ok(mine.tickets.some((x) => x.id === id), 'kim cannot see her own ticket');
    });

    await check('anonymous is refused on every ticket route; a non-staff role is not staff', async () => {
        assert.strictEqual((await t.get('/api/v1/tickets')).status, 401);
        assert.strictEqual((await t.get('/api/v1/tickets')).json().code, 'token.required');
        assert.strictEqual((await t.get('/api/v1/tickets', { json: ticket })).status, 401);
        assert.strictEqual((await t.get(`/api/v1/tickets/${id}`)).status, 401);
        assert.strictEqual((await t.get(`/api/v1/tickets/${id}/messages`, { json: { message: 'hello' } })).status, 401);
        assert.strictEqual((await t.get('/api/v1/staff/tickets')).status, 401);
        assert.strictEqual((await t.get('/api/v1/staff/tickets', { as: sam })).status, 403, 'a streamer is not staff');
        assert.strictEqual((await t.get('/api/v1/staff/tickets', { as: sam })).json().code, 'staff.forbidden');
        assert.strictEqual((await write(`/api/v1/tickets/${id}/state`, { state: 'solved' }, { as: sam })).status, 403);
    });

    await check('an app token cannot act as a person', async () => {
        const now = Math.floor(Date.now() / 1000);
        const app = signJwt({
            iss: t.network.url, sub: 'app:app_01JABCDEFGHJKMNPQRSTVWXYZ0', actor_type: 'app', aud: ['openvibe.help'],
            cap: ['help.ticket.create'], project_id: 'prj_01JABCDEFGHJKMNPQRSTVWXYZ0', env: 'production', jti: 'tok_test_app',
            iat: now, exp: now + 300,
        }, t.network.privatePem);
        const r = await t.get('/api/v1/tickets', { bearer: app, json: ticket });
        assert.strictEqual(r.status, 403, r.text);
        assert.strictEqual(r.json().code, 'help.person_required');
        assert.strictEqual((await t.get('/api/v1/tickets', { bearer: app })).status, 403);
    });

    await check('a session write must come from this site; a Bearer write need not', async () => {
        const cross = await t.get('/api/v1/tickets', { as: kim, json: ticket, headers: { 'sec-fetch-site': 'cross-site' } });
        assert.strictEqual(cross.status, 403);
        assert.strictEqual(cross.json().code, 'request.cross_site');
        const bare = await t.get('/api/v1/tickets', { as: kim, json: ticket });
        assert.strictEqual(bare.status, 403, 'no fetch metadata and no Origin: refused, as for every other write here');
        const before = (await t.get('/api/v1/tickets?limit=100', { as: kim })).json().tickets.length;
        const bearer = await t.get('/api/v1/tickets', { bearer: t.network.userToken(kim), json: { ...ticket, subject: 'Through a Bearer token' } });
        assert.strictEqual(bearer.status, 201, bearer.text);
        assert.strictEqual((await t.get('/api/v1/tickets?limit=100', { as: kim })).json().tickets.length, before + 1);
        // A GET never needs the same-origin header: nothing changes.
        assert.strictEqual((await t.get('/api/v1/tickets', { as: kim })).status, 200);
    });

    await check('replying: the person, staff, and nobody else', async () => {
        const mine = await write(`/api/v1/tickets/${id}/messages`, { message: 'It happens in Chrome and Firefox both.' });
        assert.strictEqual(mine.status, 201, mine.text);
        assert.strictEqual(mine.json().messages.length, 2);
        assert.strictEqual(mine.json().messages[1].role, 'person');
        const theirs = await write(`/api/v1/tickets/${id}/messages`, { message: 'me too' }, { as: lee });
        assert.strictEqual(theirs.status, 404, 'a stranger cannot reply');
        const staff = await write(`/api/v1/tickets/${id}/messages`, { message: 'Which browser version?' }, { as: ada });
        assert.strictEqual(staff.status, 201, staff.text);
        assert.strictEqual(staff.json().messages[2].role, 'staff', 'a staff reply is marked as staff');
        const after = (await t.get(`/api/v1/tickets/${id}`, { as: kim })).json();
        assert.strictEqual(after.messages.length, 3);
        assert.ok(after.updated_at >= after.created_at);
    });

    await check('a body is plain text: capped at 10 000 characters, and empty is refused', async () => {
        const long = await create({ ...ticket, subject: 'x'.repeat(161) });
        assert.strictEqual(long.status, 422);
        assert.match(long.json().detail, /subject/);
        const huge = await create({ subject: 'Big', message: 'x'.repeat(10_001) });
        assert.strictEqual(huge.status, 422);
        assert.match(huge.json().detail, /message/);
        const empty = await create({ subject: 'Empty', message: '   ' });
        assert.strictEqual(empty.status, 422);
        const tooLongReply = await write(`/api/v1/tickets/${id}/messages`, { message: 'y'.repeat(10_001) });
        assert.strictEqual(tooLongReply.status, 422);
        const exactly = await create({ subject: 'Exactly ten thousand', message: 'z'.repeat(10_000) });
        assert.strictEqual(exactly.status, 201, 'exactly the limit is allowed');
        assert.strictEqual((await t.get('/api/v1/sites/not-a-site', { as: kim })).status, 404);
        const unknownSite = await create({ ...ticket, site: 'evil.example' });
        assert.strictEqual(unknownSite.status, 422, 'a site must come from the catalog');
        assert.match(unknownSite.json().detail, /site/);
    });

    await check('staff set the state and read the queue, filtered', async () => {
        const bad = await write(`/api/v1/tickets/${id}/state`, { state: 'closed' }, { as: ada });
        assert.strictEqual(bad.status, 422);
        const solved = await write(`/api/v1/tickets/${id}/state`, { state: 'solved' }, { as: ada });
        assert.strictEqual(solved.status, 200);
        assert.strictEqual(solved.json().state, 'solved');
        const open = (await t.get('/api/v1/staff/tickets?state=open', { as: ada })).json();
        assert.ok(!open.tickets.some((x) => x.id === id), 'a solved ticket is not in the open queue');
        assert.deepStrictEqual(open.filter, { site: null, state: 'open' });
        assert.ok(open.counts.all >= open.counts.open + open.counts.solved, JSON.stringify(open.counts));
        const all = (await t.get('/api/v1/staff/tickets?state=all', { as: ada })).json();
        assert.ok(all.tickets.some((x) => x.id === id && x.state === 'solved'));
        const bySite = (await t.get('/api/v1/staff/tickets?state=all&site=openvibe.live', { as: gil })).json();
        assert.ok(bySite.tickets.length > 0 && bySite.tickets.every((x) => x.site === 'openvibe.live'));
        const nobody = (await t.get('/api/v1/staff/tickets?state=all&site=openvibe.food', { as: gil })).json();
        assert.deepStrictEqual(nobody.tickets, []);
    });

    await check('the pages: /tickets lists yours only, /staff is for staff, /tickets/:id is the conversation', async () => {
        const mine = await t.get('/tickets', { as: kim });
        assert.strictEqual(mine.status, 200);
        assert.ok(mine.text.includes(SUBJECT), 'the ticket is not in the list');
        const theirs = await t.get('/tickets', { as: lee });
        assert.ok(!theirs.text.includes(SUBJECT), "lee's page shows kim's ticket");
        assert.strictEqual((await t.get(`/tickets/${id}`)).status, 401, 'anonymous');
        assert.strictEqual((await t.get(`/tickets/${id}`, { as: lee })).status, 404);
        const conversation = await t.get(`/tickets/${id}`, { as: kim });
        assert.strictEqual(conversation.status, 200);
        assert.ok(conversation.text.includes('I press Go Live'), 'the description is not on the page');
        assert.ok(conversation.text.includes('Which browser version?'), 'the staff reply is not on the page');
        // The conversation's styles ride with the ticket page, not with app.css, which the home page loads too
        // (test/perf-budget.test.js holds the home page's CSS to its budget).
        assert.ok(conversation.text.includes('/css/ticket.css?v='), 'the ticket page does not load its stylesheet');
        assert.ok(!(await t.get('/')).text.includes('/css/ticket.css'), 'the home page loads the ticket stylesheet');
        assert.match((await t.get('/css/ticket.css')).text, /\.ticket-title \{[^}]*overflow-wrap: anywhere/);
        assert.ok(!/^\.(ticket-title|ticket-avatar|state-form|conversation|msg)\b/m.test((await t.get('/css/app.css')).text), 'app.css still carries the ticket page rules');
        assert.strictEqual((await t.get('/staff', { as: ada })).status, 200);
        assert.strictEqual((await t.get('/staff', { as: kim })).status, 403);
        assert.strictEqual((await t.get('/staff')).status, 401);
        const queue = await t.get('/staff?state=all&site=openvibe.live', { as: gil });
        assert.ok(queue.text.includes(`/tickets/${id}`), 'the queue does not link the ticket');
    });

    await check('the page form opens a ticket and lands on it; a cross-site form does not', async () => {
        const form = await t.get('/tickets/new', { as: kim });
        assert.strictEqual(form.status, 200);
        assert.ok(form.text.includes('class="site-pick"'), 'no site picker');
        assert.ok(form.text.includes('id="site-search"'), 'the picker has no search box');
        assert.ok(form.text.includes('class="ovk-btn ovk-btn--primary" type="submit"'), 'the submit is not the primary button');
        assert.ok(form.text.includes('>Open the ticket</span></button>'), 'the submit has no label');
        assert.match(form.text, /\/shared\/kit\.css\?v=/, 'the primary button has no stylesheet');
        // Every row is drawn the same way: the shared app icon, OpenVibe.<Name> (OpenRe.Stream as itself) and the
        // domain under it; the domain and the name both answer the search.
        const rowBodies = form.text.split('<label class="site-pick-row"').slice(1).map((s) => s.split('</label>')[0]);
        assert.strictEqual(rowBodies.length, t.ctx.catalog.sites.length, 'a catalog site is missing from the picker');
        for (const body of rowBodies) {
            assert.match(body, /class="ov-appicon"[^>]*>/, 'a row has no app icon');
            assert.match(body, /class="site-pick-name">(?:OpenVibe\.[^<]+|OpenRe.Stream)</, 'a row does not use the OpenVibe.<Name> style');
            assert.match(body, /class="site-pick-domain">[a-z0-9.-]+</, 'a row has no domain under the name');
        }
        for (const site of t.ctx.catalog.sites) {
            assert.ok(form.text.includes(`data-site="${site.id}"`), `${site.id} is not in the picker`);
            assert.ok(form.text.includes(`data-search="${`${site.fullName} ${site.shortName} ${site.id}`.toLowerCase()}"`), `${site.id} cannot be found by name and domain`);
        }
        assert.match(form.text, /class="site-pick-name">OpenVibe\.Locker</, 'a short manifest name is not shown as OpenVibe.<Name>');
        assert.match(form.text, /class="site-pick-name">OpenRe.Stream</, 'OpenRe.Stream is not shown as itself');
        const made = await t.get('/tickets', { as: kim, form: { site: 'openvibe.wiki', subject: 'A wiki question', message: 'How do I cite a source?', page_url: '' }, headers: SAME });
        assert.strictEqual(made.status, 303, made.text.slice(0, 200));
        assert.match(made.headers.get('location'), /^\/tickets\/tkt_/);
        const created = await t.get(made.headers.get('location'), { as: kim });
        assert.ok(created.text.includes('How do I cite a source?'));
        const cross = await t.get('/tickets', { as: kim, form: { subject: 'From elsewhere', message: 'nope' }, headers: { 'sec-fetch-site': 'cross-site' } });
        assert.strictEqual(cross.status, 403);
        const bad = await t.get('/tickets', { as: kim, form: { subject: '', message: '' }, headers: SAME });
        assert.strictEqual(bad.status, 422);
        assert.ok(bad.text.includes('class="site-pick"'), 'the form is not shown again');
    });

    await check('"Report a problem" from a site\'s footer starts the form with that site and page; anything else is left blank', async () => {
        const page = 'https://openvibe.live/@kim?tab=vods';
        const form = await t.get(`/tickets/new?${new URLSearchParams({ site: 'www.openvibe.live', page })}`, { as: kim });
        assert.strictEqual(form.status, 200);
        assert.ok(form.text.includes('value="openvibe.live" checked'), 'the site is not chosen');
        assert.match(form.text, /data-site-name>OpenVibe\.Live</, 'the chosen site is not in the field');
        assert.ok(form.text.includes('name="site" value=""'), 'the none option is missing');
        assert.ok(form.text.includes(`value="${page.replace('&', '&amp;')}"`) || form.text.includes(`value="${page}"`), 'the page is not filled in');
        const odd = await t.get(`/tickets/new?${new URLSearchParams({ site: 'evil.example', page: 'javascript:alert(1)' })}`, { as: kim });
        assert.ok(!odd.text.includes('name="site" value="evil.example"'), 'an unknown site is chosen');
        assert.ok(odd.text.includes('name="site" value="" checked'), 'an unknown site does not fall back to no site');
        assert.ok(!odd.text.includes('javascript:alert'), 'a non-http page is filled in');
        const long = await t.get(`/tickets/new?${new URLSearchParams({ page: `https://openvibe.live/${'x'.repeat(600)}` })}`, { as: kim });
        assert.ok(long.text.includes('name="page_url" type="text" maxlength="500" value=""'), 'a page over 500 characters is filled in');
        // Signed out, the sign-in link comes back to the same prefilled form.
        const out = await t.get(`/tickets/new?${new URLSearchParams({ site: 'openvibe.live', page })}`);
        assert.strictEqual(out.status, 401);
        assert.ok(out.text.includes(encodeURIComponent(`/tickets/new?${new URLSearchParams({ site: 'openvibe.live', page })}`)), 'sign-in loses the site and page');
    });

    await check('a reply from the page goes back to the ticket, and only from this site', async () => {
        const r = await t.get(`/tickets/${id}`, { as: kim, form: { message: 'Still happening today.' }, headers: SAME });
        assert.strictEqual(r.status, 303);
        assert.strictEqual(r.headers.get('location'), `/tickets/${id}`);
        assert.ok((await t.get(`/tickets/${id}`, { as: kim })).text.includes('Still happening today.'));
        const cross = await t.get(`/tickets/${id}`, { as: kim, form: { message: 'x' }, headers: { 'sec-fetch-site': 'cross-site' } });
        assert.strictEqual(cross.status, 403);
        assert.strictEqual((await t.get(`/tickets/${id}`, { as: lee, form: { message: 'x' }, headers: SAME })).status, 404);
        const state = await t.get(`/tickets/${id}/state`, { as: ada, form: { state: 'waiting' }, headers: SAME });
        assert.strictEqual(state.status, 303);
        assert.strictEqual((await t.get(`/api/v1/tickets/${id}`, { as: kim })).json().state, 'waiting');
    });

    await check('a double click or a resent form opens one ticket and sends one reply', async () => {
        const form = { site: 'openvibe.chat', subject: 'Pressed twice', message: 'The button did nothing, so I pressed it again.', page_url: '' };
        const send = () => t.get('/tickets', { as: lee, form, headers: SAME });
        const [a, b] = await Promise.all([send(), send()]);
        assert.strictEqual(a.status, 303, a.text.slice(0, 200));
        assert.strictEqual(b.status, 303, b.text.slice(0, 200));
        assert.strictEqual(a.headers.get('location'), b.headers.get('location'), 'two tickets from one double click');
        assert.strictEqual((await send()).headers.get('location'), a.headers.get('location'), 'a resent form opens a second ticket');
        const other = await t.get('/tickets', { as: lee, form: { ...form, message: 'Something else this time.' }, headers: SAME });
        assert.notStrictEqual(other.headers.get('location'), a.headers.get('location'), 'a different message is a new ticket');
        const mine = (await t.get('/api/v1/tickets', { as: lee })).json().tickets.filter((x) => x.subject === 'Pressed twice');
        assert.strictEqual(mine.length, 2, `${mine.length} tickets`);

        const where = a.headers.get('location');
        const reply = () => t.get(where, { as: lee, form: { message: 'Any news?' }, headers: SAME });
        await Promise.all([reply(), reply()]);
        await reply();
        const msgs = (await t.get(`/api/v1${where}`, { as: lee })).json().messages.filter((m) => m.body === 'Any news?');
        assert.strictEqual(msgs.length, 1, `${msgs.length} copies of one reply`);
    });

    await check('a chat-removal request sent with its questions unanswered is refused, and kept in the form', async () => {
        const pre = await t.get('/tickets/new?topic=chat-removal', { as: lee });
        const message = /<textarea[^>]*>([\s\S]*?)<\/textarea>/.exec(pre.text)[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&');
        assert.ok(message.includes('Message link or quote:'), 'the form is not prefilled');
        const subject = 'Remove a message from the public chat archive';
        // A browser sends a textarea's line breaks as CRLF.
        const blank = await t.get('/tickets', { as: lee, form: { site: '', subject, message: message.replace(/\n/g, '\r\n'), page_url: '' }, headers: SAME });
        assert.strictEqual(blank.status, 422, 'an unanswered removal request is opened as a ticket');
        assert.ok(blank.text.includes('Add the message link or quote'), 'the refusal does not say what is missing');
        assert.ok(blank.text.includes('Message link or quote:'), 'the form loses the questions');
        // Still nothing answered: a space typed after a question, or a question that did not apply deleted.
        for (const [what, touched] of [
            ['a space typed after a question', message.replace('Message link or quote:\n', 'Message link or quote: \n')],
            ['the relayed-name question deleted', message.replace(/\n\nFor a relayed name:[^\n]*/, '')],
            ['a lone dot under a question', message.replace('Message link or quote:\n', 'Message link or quote:\n.\n')],
            ['a dash after each question', message.replace(/:\n/g, ': -\n')],
            ['the first line\'s full stop deleted', message.replace('archive.\n', 'archive\n')],
            ['a question\'s colon deleted', message.replace('Message link or quote:', 'Message link or quote')],
            ['the questions joined onto one line', message.replace(/\n+/g, ' ')],
            ['the questions in lower case', message.toLowerCase()],
            ['only the relayed-name example deleted', message.replace(' (a link to your profile on that platform, a post, or a profile code)', '')],
            ['only the why example deleted', message.replace(' (it is mine, about me, private information, or illegal)', '')],
            ['every example in brackets deleted', message.replace(/ \([^)]*\)/g, '')],
            ['every question but one deleted', 'Message link or quote:'],
            ['only the dot in OpenVibe.Chat deleted', message.replace('OpenVibe.Chat', 'OpenVibeChat')],
            ['the dot in OpenVibe.Chat replaced by a space', message.replace('OpenVibe.Chat', 'OpenVibe Chat')],
            ['only " or quote" deleted from the link question', message.replace('Message link or quote:', 'Message link:')],
            ['only "link or" deleted from the link question', message.replace('Message link or quote:', 'Message quote:')],
            ['a word deleted from the first line and from the why question', message.replace('public chat message', 'message').replace('it should come down', 'come down')],
        ]) {
            assert.notStrictEqual(touched, message, `${what}: the test did not change the message`);
            const r = await t.get('/tickets', { as: lee, form: { site: 'openvibe.chat', subject, message: touched, page_url: '' }, headers: SAME });
            assert.strictEqual(r.status, 422, `${what}: an unanswered removal request is opened as a ticket`);
            const viaApi = await t.get('/api/v1/tickets', { as: lee, json: { subject, message: touched }, headers: SAME });
            assert.strictEqual(viaApi.status, 422, `${what}: the API opens an unanswered removal request as a ticket`);
        }
        // A question of the form's words under the person's own subject is a ticket, not the form sent back.
        const question = { site: '', subject: 'A question about the chat archive', message: 'Message link or quote?', page_url: '' };
        assert.strictEqual((await t.get('/tickets', { as: lee, form: question, headers: SAME })).status, 303, 'a short question of the same words is refused by the form');
        assert.strictEqual((await t.get('/api/v1/tickets', { as: lee, json: { subject: question.subject, message: question.message }, headers: SAME })).status, 201, 'a short question of the same words is refused by the API');
        // A request of the person's own that happens to reuse the form's words, in the form's order, is a ticket.
        const ownRequest = { site: '', subject: 'My archived post', message: 'Please remove a message from the archive. It is mine.', page_url: 'https://openvibe.chat/archive/m/42' };
        assert.strictEqual((await t.get('/tickets', { as: lee, form: ownRequest, headers: SAME })).status, 303, 'a request in the form\'s words is refused by the form');
        assert.strictEqual((await t.get('/api/v1/tickets', { as: lee, json: ownRequest, headers: SAME })).status, 201, 'a request in the form\'s words is refused by the API');
        // A request of eight of the first line's words, with the message link in page_url, is a request: only the
        // questions make a message the form.
        const homeAddress = { site: '', subject: 'My home address is visible', message: 'Please remove a public message from the archive.', page_url: 'https://openvibe.chat/archive/m/43' };
        assert.strictEqual((await t.get('/tickets', { as: lee, form: homeAddress, headers: SAME })).status, 303, 'a request of the first line\'s words is refused by the form');
        assert.strictEqual((await t.get('/api/v1/tickets', { as: lee, json: homeAddress, headers: SAME })).status, 201, 'a request of the first line\'s words is refused by the API');
        // The whole first line alone, with every question deleted, is still the form.
        const leadOnly = { subject: 'My archived post', message: message.split('\n')[0] };
        assert.strictEqual((await t.get('/tickets', { as: lee, form: { ...leadOnly, site: '', page_url: '' }, headers: SAME })).status, 422, 'the form\'s first line alone is opened as a ticket');
        assert.strictEqual((await t.get('/api/v1/tickets', { as: lee, json: leadOnly, headers: SAME })).status, 422, 'the API opens the form\'s first line alone as a ticket');
        // Under the form's own subject, with page_url blank, the first line with words deleted and every question
        // deleted is still the form: it leaves staff no link, quote or reason.
        const lead = message.split('\n')[0];
        for (const [what, cut] of [
            ['everything after "Please" deleted', 'Please'],
            ['everything after "Please remove" deleted', 'Please remove'],
            ['the first line with "chat" and "OpenVibe.Chat" deleted', 'Please remove a public message from the archive.'],
            ['the first line\'s last word deleted', lead.replace(' archive.', '')],
        ]) {
            assert.notStrictEqual(cut, lead, `${what}: the test did not change the first line`);
            assert.strictEqual((await t.get('/tickets', { as: lee, form: { site: '', subject, message: cut, page_url: '' }, headers: SAME })).status, 422, `${what}: the form opens a ticket of the form's subject and first-line words`);
            assert.strictEqual((await t.get('/api/v1/tickets', { as: lee, json: { subject, message: cut }, headers: SAME })).status, 422, `${what}: the API opens a ticket of the form's subject and first-line words`);
        }
        // The form with the dot in OpenVibe.Chat deleted is still the form, under a subject of the person's own too.
        const noDot = { subject: 'My archived post', message: message.replace('OpenVibe.Chat', 'OpenVibeChat') };
        assert.strictEqual((await t.get('/tickets', { as: lee, form: { ...noDot, site: '', page_url: '' }, headers: SAME })).status, 422, 'the form without one dot is opened as a ticket');
        assert.strictEqual((await t.get('/api/v1/tickets', { as: lee, json: noDot, headers: SAME })).status, 422, 'the API opens the form without one dot as a ticket');
        // The form with only " or quote" deleted is still the form, under a subject of the person's own too.
        const noQuote = { subject: 'My archived post', message: message.replace('Message link or quote:', 'Message link:') };
        assert.strictEqual((await t.get('/tickets', { as: lee, form: { ...noQuote, site: '', page_url: '' }, headers: SAME })).status, 422, 'the form without " or quote" is opened as a ticket');
        assert.strictEqual((await t.get('/api/v1/tickets', { as: lee, json: noQuote, headers: SAME })).status, 422, 'the API opens the form without " or quote" as a ticket');
        // An answer made of the form's own words, written under the question it answers, is an answer.
        const ownWords = message.replace('(it is mine, about me, private information, or illegal):\n', '(it is mine, about me, private information, or illegal):\nIt is mine.\n');
        assert.strictEqual((await t.get('/tickets', { as: lee, form: { site: '', subject, message: ownWords, page_url: '' }, headers: SAME })).status, 303, 'an answer in the form\'s own words is refused');
        // The API opens tickets by the same rules as the form.
        const api = await t.get('/api/v1/tickets', { as: lee, json: { subject, message }, headers: SAME });
        assert.strictEqual(api.status, 422, 'the API opens an unanswered removal request as a ticket');
        assert.strictEqual(api.json().code, 'ticket.invalid');
        const answeredApi = await t.get('/api/v1/tickets', { as: lee, json: { subject, message: message.replace('Message link or quote:', 'Message link or quote: https://openvibe.chat/archive/m/7') }, headers: SAME });
        assert.strictEqual(answeredApi.status, 201, 'the API refuses an answered removal request');
        const dotTicket = await t.get('/tickets', { as: lee, form: { site: '', subject: 'A dot', message: '.', page_url: '' }, headers: SAME });
        assert.strictEqual(dotTicket.status, 303, 'a message that is not the removal form is refused by it');
        const sameLine = message.replace('Message link or quote:', 'Message link or quote: https://openvibe.chat/archive/m/9');
        assert.strictEqual((await t.get('/tickets', { as: lee, form: { site: '', subject, message: sameLine, page_url: '' }, headers: SAME })).status, 303, 'an answer on the question line is refused');
        const filled = message.replace('Message link or quote:\n', 'Message link or quote:\nhttps://openvibe.chat/archive/m/123\n');
        const sent = await t.get('/tickets', { as: lee, form: { site: '', subject, message: filled, page_url: '' }, headers: SAME });
        assert.strictEqual(sent.status, 303, sent.text.slice(0, 200));
    });

    await check('a body is rendered escaped, with its line breaks kept', async () => {
        const nasty = 'First line\n\n<script>alert(1)</script> & <b>bold</b>';
        const r = await create({ subject: 'Escaping <script>', message: nasty });
        assert.strictEqual(r.status, 201, r.text);
        const page = await t.get(`/tickets/${r.json().id}`, { as: kim });
        assert.ok(!page.text.includes('<script>alert(1)</script>'), 'the body was rendered raw');
        assert.ok(page.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'the body is not shown escaped');
        assert.ok(page.text.includes('&amp; &lt;b&gt;bold&lt;/b&gt;'), 'ampersands and tags');
        assert.ok(!page.text.includes('<h1>Escaping <script>'), 'the subject was rendered raw');
        assert.ok(page.text.includes('&lt;script&gt;</h1>'), 'the subject is not shown escaped');
        assert.strictEqual(r.json().subject, 'Escaping <script>', 'the stored text is what was typed');
        assert.ok((await t.get(`/api/v1/tickets/${r.json().id}`, { as: kim })).json().messages[0].body.includes('First line\n\n<script>'), 'the stored body lost its line breaks');
    });

    await check('a page URL is stored and shown as text; only http(s) becomes a link', async () => {
        const r = await create({ subject: 'With a strange page URL', message: 'Where I was.', page_url: 'javascript:alert(1)' });
        assert.strictEqual(r.status, 201);
        const stored = (await t.get(`/api/v1/tickets/${r.json().id}`, { as: kim })).json();
        assert.strictEqual(stored.page_url, 'javascript:alert(1)', 'the text is kept as typed');
        const page = await t.get(`/tickets/${r.json().id}`, { as: kim });
        assert.ok(page.text.includes('javascript:alert(1)'), 'the text is not shown');
        assert.ok(!page.text.includes('href="javascript:'), 'a javascript: URL became a link');
        const good = await create({ subject: 'With a real page URL', message: 'Where I was.', page_url: 'https://openvibe.help/sites' });
        const goodPage = await t.get(`/tickets/${good.json().id}`, { as: kim });
        assert.ok(goodPage.text.includes('href="https://openvibe.help/sites"'), 'an https URL is not a link');
    });

    await check('no token ever comes back on a ticket page or in the database', async () => {
        const token = t.network.userToken(kim);
        const page = await t.get(`/tickets/${id}`, { as: kim });
        assert.ok(!page.text.includes(token) && !page.text.includes('eyJ'), 'a token is on the page');
        const dump = await t.dbDump();
        assert.ok(!dump.includes(token), 'a token is in the database');
    });

    await check('the tables are help_tickets and help_messages, with tkt_ and msg_ ids', async () => {
        const tables = (await t.ctx.s.db.many("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()")).map((r) => r.name);
        for (const name of ['help_tickets', 'help_messages']) assert.ok(tables.includes(name), `${name} is missing (have ${tables.join(', ')})`);
        const rows = await t.ctx.s.db.many('SELECT * FROM help_tickets WHERE subject = $1', [SUBJECT]);
        assert.strictEqual(rows.length, 1);
        assert.deepStrictEqual(Object.keys(rows[0]).sort(), ['created_at', 'guest_answer_notified_at', 'guest_contact', 'guest_contact_hash', 'guest_form', 'guest_key', 'guest_mail_consent_at', 'guest_stopped_at', 'id', 'page_url', 'probably_spam_at', 'requester', 'safety_reason', 'safety_report', 'site', 'state', 'subject', 'updated_at']);
        assert.match(rows[0].id, TKT);
        assert.match(rows[0].requester, /^user:usr_/);
        assert.deepStrictEqual([rows[0].guest_contact, rows[0].guest_form, rows[0].guest_key, rows[0].guest_mail_consent_at], [null, null, null, null], 'a ticket opened with an account carries nothing of a guest');
        assert.ok(['open', 'waiting', 'solved'].includes(rows[0].state), `unexpected state ${rows[0].state}`);
        const msgs = await t.ctx.s.db.many('SELECT id, role FROM help_messages WHERE ticket_id = $1 ORDER BY id', [rows[0].id]);
        assert.ok(msgs.length >= 4, `only ${msgs.length} messages`);
        assert.ok(msgs.every((m) => /^msg_[0-9A-HJKMNP-TV-Z]{26}$/.test(m.id)), 'a message id is not msg_<ULID>');
        assert.deepStrictEqual([...new Set(msgs.map((m) => m.role))].sort(), ['person', 'staff']);
    });

    await check('opening tickets is limited per caller: 6 a minute, then 429 with Retry-After', async () => {
        let clock = Date.UTC(2026, 9, 8, 9, 0, 15);
        const tl = await boot({ callerLimits: true, limitsNow: () => clock });
        const rosa = tl.network.addUser('rosa');
        const sam2 = tl.network.addUser('sam2');
        try {
            for (let i = 0; i < 6; i++) {
                const r = await tl.get('/api/v1/tickets', { as: rosa, json: { subject: `One ${i}`, message: 'body' }, headers: SAME });
                assert.strictEqual(r.status, 201, `request ${i + 1}: ${r.text.slice(0, 120)}`);
            }
            const over = await tl.get('/api/v1/tickets', { as: rosa, json: { subject: 'Seven', message: 'body' }, headers: SAME });
            assert.strictEqual(over.status, 429);
            assert.strictEqual(over.json().code, 'rate_limited');
            assert.ok(Number(over.headers.get('retry-after')) > 0, 'no Retry-After');
            assert.ok(over.json().detail.includes('help.ticket.create'), over.json().detail);
            assert.strictEqual((await tl.get('/api/v1/tickets', { as: sam2, json: { subject: 'Mine', message: 'body' }, headers: SAME })).status, 201, 'another person still opens one');
            // The page form is the same action through another door: it shares the counter and answers HTML.
            const form = await tl.get('/tickets', { as: rosa, form: { subject: 'From the form', message: 'body' }, headers: SAME });
            assert.strictEqual(form.status, 429, 'the form is a way round the limit');
            assert.match(form.headers.get('content-type'), /^text\/html/);
            assert.ok(form.text.includes('Too many requests'), 'the form got JSON instead of a page');
            clock += 60_000;
            assert.strictEqual((await tl.get('/api/v1/tickets', { as: rosa, json: { subject: 'Next minute', message: 'body' }, headers: SAME })).status, 201);
        } finally { await tl.close(); }
    });

    await check('the ticket flow states what a reader gets back and how long a first reply has taken', async () => {
        let clock = Date.UTC(2026, 9, 30, 12, 0, 0);
        const tp = await boot({ now: () => clock });
        try {
            const empty = await tp.get('/tickets/new');
            assert.strictEqual(empty.status, 401);
            assert.ok(empty.text.includes('Tickets go to the OpenVibe team, not a bot'), 'no person, no bot stated');
            assert.ok(empty.text.includes('First-reply time: not enough data yet'), 'an unmeasured time was invented');

            const writer = tp.network.addUser('writer');
            const helper = tp.network.addUser('helper', { role: 'admin' });
            const made = await store.create(tp.ctx.s, {
                requester: `user:${writer.subject}`, site: '', subject: 'A question',
                pageUrl: null, body: 'What happens next?',
            });
            clock += 45 * 60_000;
            await store.addMessage(tp.ctx.s, made.id, { author: `user:${helper.subject}`, role: 'staff', body: 'Here is the answer.' });
            const measured = await tp.get('/tickets/new');
            assert.ok(measured.text.includes('Median first reply: 45 min (1 ticket so far).'), 'the small-sample median is not shown');
            const list = await tp.get('/tickets', { as: writer });
            assert.strictEqual(list.status, 200);
            assert.ok(list.text.includes('Median first reply: 45 min'), 'the ticket list does not carry the promise');
            const one = await tp.get(`/tickets/${made.id}`, { as: writer });
            assert.ok(one.text.includes('Median first reply: 45 min'), 'the conversation does not carry the promise');

            // Four more answered tickets at 30 min: five answered in all, so the page drops the "(n so far)" rest.
            for (let i = 0; i < 4; i++) {
                const more = await store.create(tp.ctx.s, {
                    requester: `user:${writer.subject}`, site: '', subject: `A follow-up ${i + 1}`,
                    pageUrl: null, body: 'What happens next?',
                });
                clock += 30 * 60_000;
                await store.addMessage(tp.ctx.s, more.id, { author: `user:${helper.subject}`, role: 'staff', body: 'Here is the answer.' });
            }
            const five = await tp.get('/tickets/new');
            assert.ok(five.text.includes('Median first reply: 30 min.'), 'the five-ticket median is not shown alone');
            assert.ok(!five.text.includes('tickets so far'), 'the sample rest is still shown at five tickets');
        } finally { await tp.close(); }
    });

    await t.close();
    done();
})().catch((err) => { console.error(err); process.exit(1); });
