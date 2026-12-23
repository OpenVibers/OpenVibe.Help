'use strict';
/**
 * One named feature that is here and one that is not, checked the same way on every surface (SEARCH-04).
 *
 * Here: Tickets. The Help nav links Your tickets, Help's own site page and its Markdown twin list the Tickets
 * feature, the routes it names answer (the form, the API, the OpenAPI document), and the home's caption offers it.
 *
 * Not here: replies by email. Help has no mail path, so every surface that describes tickets says the same sentence
 * (tickets.REPLY_WHERE): the ticket pages, the home and its twin, the API guide and its twin, and llms.txt. No surface
 * says anything else about email, no route or ticket field carries an address, and a staff reply calls nobody.
 */
const assert = require('assert');
const { esc } = require('../server/render/html');
const { REPLY_WHERE } = require('../server/tickets/tickets');
const { boot, check, done } = require('./helpers/boot');

const SAME = { 'sec-fetch-site': 'same-origin' };
const HELP = 'openvibe.help';
const SENTENCE = 'Replies show on the ticket\'s page under Your tickets; they are not sent by email.';

/** The visible page: after the head, without scripts, so a meta tag or JSON-LD cannot stand in for it. */
const body = (htmlText) => htmlText.slice(htmlText.indexOf('</head>')).replace(/<script[\s\S]*?<\/script>/g, '');
/**
 * A claim that a reply (or anything) reaches you by email, once the one sentence is taken out. The words only: the
 * network list on a page names OpenVibe.Email as a site, which is not a claim about tickets.
 */
const EMAIL_CLAIM = /\b(?:by|via|over|through|in your|to your|an|we(?:'| wi)ll|will|get an?) e-?mails?\b|\be-?mail(?:ed|s)? (?:you|them|me|the person|a reply|replies|notifications?|alerts?)\b/gi;
const words = (text) => text.replace(/<[^>]*>/g, ' ').replace(/&#39;|&#x27;/g, '\'').replace(/&amp;/g, '&');
const otherEmailWords = (text, sentence) => words(text).split(sentence).join('').match(EMAIL_CLAIM) || [];

(async () => {
    const t = await boot();
    const kim = t.network.addUser('kim');
    const ada = t.network.addUser('ada', { role: 'admin' });
    const site = t.ctx.catalog.get(HELP);
    const pillar = site && site.pillars.find((p) => p.title === 'Tickets');

    await check('the sentence is the one the pages say (a test copy cannot drift from it)', async () => {
        assert.strictEqual(REPLY_WHERE, SENTENCE);
    });

    await check('Tickets is here: Help nav, its site page and twin, the routes it names, and the home caption', async () => {
        assert.ok(site && site.live && pillar, `${HELP} is live and lists a Tickets feature`);

        const home = await t.get('/');
        assert.strictEqual(home.status, 200);
        assert.match(home.text, /"label":"Your tickets","href":"\/tickets"/, 'the Help nav links Your tickets');
        assert.match(home.text, /"label":"Tickets","href":"\/tickets"/, 'the phone tab bar links Tickets');
        assert.ok(body(home.text).includes('Sign in to open a ticket'), 'the home caption offers a ticket, signed out');
        assert.ok(body((await t.get('/', { as: kim })).text).includes('href="/tickets/new">Open a ticket</a>'), 'and signed in');

        const page = await t.get(`/sites/${HELP}`);
        assert.strictEqual(page.status, 200);
        assert.ok(body(page.text).includes(`<li><b>Tickets</b> <span class="muted">${esc(pillar.text)}</span></li>`), 'the site page lists it');
        assert.ok(body(page.text).includes('What you can do'), 'as something it does today');
        const twin = await t.get(`/sites/${HELP}.md`);
        assert.strictEqual(twin.status, 200);
        assert.ok(twin.text.includes('Tickets') && twin.text.includes(pillar.text), 'the Markdown twin lists it too');
        const api = (await t.get(`/api/v1/sites/${HELP}`)).json();
        assert.deepStrictEqual(api.pillars.find((p) => p.title === 'Tickets'), { title: 'Tickets', text: pillar.text });

        const form = await t.get('/tickets/new');
        assert.strictEqual(form.status, 401, 'the form is a real route that asks for sign-in, not a 404');
        assert.ok(body(form.text).includes('Sign in with OpenVibe'));
        assert.ok(body((await t.get('/tickets/new', { as: kim })).text).includes('action="/tickets"'), 'signed in, the form posts');
        const anon = await t.get('/api/v1/tickets', { json: { subject: 'x', message: 'y' } });
        assert.strictEqual(anon.status, 401);
        assert.match(anon.text, /token\.required/);
        const made = await t.get('/api/v1/tickets', { as: kim, headers: SAME, json: { subject: 'Where is my reply?', message: 'Asking.' } });
        assert.strictEqual(made.status, 201, made.text);
        const openapi = (await t.get('/openapi.json')).json();
        assert.ok(openapi.paths['/api/v1/tickets'] && openapi.paths['/api/v1/tickets'].post, 'OpenAPI names POST /api/v1/tickets');
    });

    await check('replies by email are not here, and every ticket surface says so in the same words', async () => {
        const made = await t.get('/api/v1/tickets', { as: kim, headers: SAME, json: { subject: 'Write back to me', message: 'Please answer.', email: 'kim@example.com' } });
        assert.strictEqual(made.status, 201, made.text);
        const id = made.json().id;
        assert.ok(!made.text.includes('kim@example.com') && !/"e-?mail/i.test(made.text), 'a ticket has no email field');

        const surfaces = [
            ['the home, signed out', await t.get('/')],
            ['the home, signed in', await t.get('/', { as: kim })],
            ['the ticket form', await t.get('/tickets/new', { as: kim })],
            ['the ticket form, signed out', await t.get('/tickets/new')],
            ['your tickets', await t.get('/tickets', { as: kim })],
            ['one ticket', await t.get(`/tickets/${id}`, { as: kim })],
            ['the API guide', await t.get('/docs')],
        ];
        for (const [name, r] of surfaces) {
            assert.ok(r.status === 200 || r.status === 401, `${name}: ${r.status}`);
            const text = body(r.text);
            assert.ok(text.includes(esc(SENTENCE)), `${name} says where replies show`);
            assert.deepStrictEqual(otherEmailWords(text, SENTENCE), [], `${name} says nothing else about email`);
        }
        for (const path of ['/index.md', '/docs.md']) {
            const twin = await t.get(path);
            assert.strictEqual(twin.status, 200, path);
            assert.ok(twin.text.includes(SENTENCE), `the twin ${path} says it word for word`);
            assert.deepStrictEqual(otherEmailWords(twin.text, SENTENCE), [], `the twin ${path} says nothing else about email`);
        }
        const llms = (await t.get('/llms.txt')).text;
        assert.ok(llms.includes(SENTENCE), 'llms.txt says it word for word');
        assert.deepStrictEqual(otherEmailWords(llms, SENTENCE), []);

        const openapi = await t.get('/openapi.json');
        assert.ok(!/mail|notif/i.test(Object.keys(openapi.json().paths).join(' ')), 'no email or notification route');

        const before = t.network.requests.length;
        const reply = await t.get(`/api/v1/tickets/${id}/messages`, { as: ada, headers: SAME, json: { message: 'We answered here.' } });
        assert.strictEqual(reply.status, 201, reply.text);
        assert.deepStrictEqual(t.network.requests.slice(before).map((q) => q.path).filter((p) => /mail|notif/i.test(p)), [], 'a staff reply calls nobody to send it');
    });

    await t.close();
    done();
})();
