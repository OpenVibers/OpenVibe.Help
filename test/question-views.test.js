'use strict';
/**
 * Views on every question (the owner, 12-25: "add the views feature to everything else … so we can see how many
 * engagement"). Every question card — the home's popular questions, a site's questions, the questions under an answer,
 * the search hits — names its item as help:question:<path> and holds a [data-ov-view-count] place in its meta line; the
 * question's own page says data-help-view-open="help:question:<path>" on <main> and shows the same number by its date. One
 * item, one ref. A ticket (private) carries no ref and no count place.
 *
 * The last check runs openvibe-shared's own ov-views.js (the pinned one) over the rendered pages with Media's count API
 * stubbed, behind the page's own inline client: the places fill with the eye and the number, the question page's open
 * reaches Media's POST (the client opens main's item through OpenVibeViews.open; Help has no sender of its own), and a
 * ticket page asks for nothing and sends nothing. For a crawler, Shared's navbar hands it an empty ov-views.js: the
 * page loads the pinned /shared copy itself, and the crawler's open still reaches Media.
 */
const assert = require('assert');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const { boot, check, done } = require('./helpers/boot');

const SAME = { 'sec-fetch-site': 'same-origin' };
const ref = (a) => `help:question:${a.path}`;

(async () => {
    const t = await boot();
    const kim = t.network.addUser('kim');
    const ada = t.network.addUser('ada', { role: 'admin' });
    const { catalog } = t.ctx;
    const doc = async (p, o) => {
        const r = await t.get(p, o);
        assert.strictEqual(r.status, 200, `${p}: ${r.status}`);
        return parseHTML(r.text).document;
    };
    /** A card: it names the question, and its count place is its own (an empty one, or one naming the same item). */
    const assertCard = (card, a, where) => {
        assert.ok(card, `${where}: no card for ${a.path}`);
        const named = card.getAttribute('data-ov-view') || card.querySelector('[data-ov-view]')?.getAttribute('data-ov-view');
        assert.strictEqual(named, ref(a), `${where}: the card names ${named}, not ${ref(a)}`);
        const places = card.querySelectorAll('[data-ov-view-count]');
        assert.strictEqual(places.length, 1, `${where}: ${a.path} has ${places.length} count places`);
        const own = places[0].getAttribute('data-ov-view-count');
        assert.ok(own === '' || own === ref(a), `${where}: the count place names ${own}`);
        assert.strictEqual(places[0].textContent, '', `${where}: the place is empty until Shared fills it (no 0)`);
    };

    await check('every popular question on the home carries its ref and a count place in its meta line', async () => {
        const d = await doc('/');
        const cards = [...d.querySelectorAll('.q-faq details > summary')];
        assert.ok(catalog.popular.length > 0, 'the catalog has popular questions');
        assert.strictEqual(cards.length, catalog.popular.length);
        catalog.popular.forEach((a, i) => {
            assertCard(cards[i], a, '/');
            assert.ok(cards[i].querySelector('.q-meta .q-site + [data-ov-view-count]'), 'the number stands beside the site name');
        });
    });

    await check('every question of every site page, and the site page itself', async () => {
        let seen = 0;
        for (const site of catalog.sites) {
            const articles = catalog.bySite.get(site.id) || [];
            if (!articles.length) continue;
            const d = await doc(`/sites/${site.id}`);
            const cards = [...d.querySelectorAll('article.faq-item')];
            assert.strictEqual(cards.length, articles.length, site.id);
            articles.forEach((a, i) => assertCard(cards[i], a, `/sites/${site.id}`));
            seen += articles.length;
        }
        assert.strictEqual(seen, catalog.articles.length, 'every question was on its site page');
    });

    await check('every question page opens its own item, shows its number by the date, and counts the questions under it', async () => {
        for (const a of catalog.articles) {
            const d = await doc(a.path);
            assert.strictEqual(d.getElementById('main').getAttribute('data-help-view-open'), ref(a), a.path);
            assert.strictEqual(d.getElementById('main').getAttribute('data-ov-view-open'), null, `${a.path}: no marker Shared would open beside Help's client`);
            const meta = d.querySelector('.answer-meta');
            const place = meta && meta.querySelector('[data-ov-view-count]');
            assert.ok(place, `${a.path}: no count place in the meta line`);
            assert.strictEqual(place.getAttribute('data-ov-view-count'), ref(a), `${a.path}: the page's number is its own item's`);
            assert.ok(place.previousElementSibling && place.previousElementSibling.tagName === 'TIME', `${a.path}: the number stands with the time`);
            const others = (catalog.bySite.get(a.site) || []).filter((x) => x.slug !== a.slug);
            const cards = [...d.querySelectorAll('.q-list li')];
            assert.strictEqual(cards.length, others.length, a.path);
            others.forEach((x, i) => assertCard(cards[i], x, a.path));
        }
    });

    await check('every help article in a search carries its ref and a count place naming the same item', async () => {
        const d = await doc('/search?q=live');
        const cards = [...d.querySelectorAll('ol.results > li')];
        assert.ok(cards.length > 0, 'the search found articles');
        for (const li of cards) {
            const a = catalog.articles.find((x) => x.path === li.querySelector('a').getAttribute('href'));
            assertCard(li, a, '/search');
            assert.strictEqual(li.querySelector('[data-ov-view-count]').getAttribute('data-ov-view-count'), ref(a));
        }
    });

    await check('a ticket (private) and the staff list carry no ref, no open and no count place', async () => {
        const made = await t.get('/api/v1/tickets', { as: kim, json: { subject: 'Views stay off my ticket', message: 'Nothing here is counted.', site: 'openvibe.live' }, headers: SAME });
        assert.strictEqual(made.status, 201, made.text);
        const id = made.json().id || made.json().ticket.id;
        for (const [p, as] of [['/tickets', kim], [`/tickets/${id}`, kim], [`/tickets/${id}`, ada], ['/staff', ada]]) {
            const r = await t.get(p, { as });
            assert.strictEqual(r.status, 200, `${p}: ${r.status}`);
            assert.ok(!/data-ov-view/.test(r.text), `${p}: a private page names a view`);
        }
    });

    await check('Shared\'s ov-views.js fills each place with the eye and Media\'s number, nothing when Media fails; a ticket page asks for nothing', async () => {
        const run = async (html, { down = false, crawler = false, navLoader = '', ua = '' } = {}) => {
            const { document, window } = parseHTML(html);
            // What the navbar leaves behind before a page's own scripts run: its ov-views loader tag (for a crawler an
            // empty data: script, Shared navbar.js siblingV) and window.__ovCrawler for a crawler.
            let navEl = null;
            if (navLoader) { navEl = document.createElement('script'); navEl.id = 'ov-views-loader'; navEl.setAttribute('src', navLoader); document.head.appendChild(navEl); }
            const asked = [];
            const sent = [];
            const on = new Map();   // the window's listeners: leaving the page fires its pagehide, which flushes the queue at once
            const sandbox = {
                document,
                addEventListener(type, fn) { if (!on.has(type)) on.set(type, new Set()); on.get(type).add(fn); },
                removeEventListener(type, fn) { if (on.has(type)) on.get(type).delete(fn); }, innerWidth: 390, innerHeight: 844, location: new URL('https://openvibe.help/'), navigator: ua ? { userAgent: ua } : {}, console,
                setTimeout, clearTimeout, URL, URLSearchParams, Map, WeakMap, Set, JSON, Math, Date, Number, String, Array, Object, Promise,
                sessionStorage: { getItem: () => null, setItem: () => {} },
                crypto: { getRandomValues: (b) => b.fill(7) },
                IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
                MutationObserver: class { observe() {} disconnect() {} },
                fetch: async (url, init) => {
                    const u = new URL(url);
                    if (!init || init.method !== 'POST') {
                        const refs = JSON.parse(u.searchParams.get('refs'));
                        asked.push(...refs.map((r) => `${r.service}:${r.kind}:${r.id}`));
                        if (down) return { ok: false, status: 500, json: async () => ({}) };
                        return { ok: true, json: async () => ({ counts: Object.fromEntries(refs.map((r) => [`${r.service}:${r.kind}:${r.id}`, { views: 87 }])) }) };
                    }
                    sent.push(JSON.parse(init.body));
                    return { ok: true, json: async () => ({}) };
                },
            };
            sandbox.window = sandbox;
            sandbox.globalThis = sandbox;
            if (crawler) sandbox.__ovCrawler = true;
            // The page's own inline scripts, as the browser runs them (before the deferred navbar's async loads finish);
            // then the ov-views.js the page or the navbar put in <head>, fetched from this app (the pinned /shared copy),
            // and its load event, as the browser would. A data: copy (the navbar's for a crawler) is empty.
            const context = vm.createContext(sandbox);
            for (const sc of document.querySelectorAll('body script:not([src])')) {
                const type = sc.getAttribute('type');
                if (!type || type === 'text/javascript') vm.runInContext(sc.textContent, context, { filename: 'page-inline.js' });
            }
            const loaded = [];
            for (const id of ['ov-views-loader', 'help-views-loader']) {
                const el = document.getElementById(id);
                if (!el) continue;
                const src = el.getAttribute('src') || '';
                if (el !== navEl) loaded.push(src);
                if (/^data:/.test(src)) continue;
                const got = await t.get(src);
                assert.strictEqual(got.status, 200, `${src}: ${got.status}`);
                vm.runInContext(got.text, context, { filename: src });
                el.dispatchEvent(new window.Event('load'));
            }
            await new Promise((r) => setTimeout(r, 150));
            for (const fn of [...(on.get('pagehide') || [])]) fn({ type: 'pagehide', persisted: false });
            const opens = sent.flatMap((b) => b.events).filter((e) => e.how === 'open').map((e) => ({ ref: `${e.ref.service}:${e.ref.kind}:${e.ref.id}`, site: e.ref.site, seconds: e.seconds }));
            return { document, asked, sent, opens, loaded };
        };
        const a = catalog.articles[0];
        const page = await run((await t.get(a.path)).text);
        const place = page.document.querySelector('.answer-meta [data-ov-view-count]');
        assert.ok(place.querySelector('.ov-view-eye'), 'the eye is drawn');
        assert.strictEqual(place.querySelector('.ov-view-num').textContent, '87');
        assert.strictEqual(place.getAttribute('aria-label'), '87 views');
        assert.ok(page.asked.includes(ref(a)), 'the page asked for its own item');
        for (const li of page.document.querySelectorAll('.q-list li')) assert.strictEqual(li.querySelector('.ov-view-num').textContent, '87');
        // The page open itself: Shared sends help:question:<path> as an open at 0 s, and once more as the page is left.
        assert.ok(page.opens.length >= 1, `the question page sent no open to Media (${JSON.stringify(page.sent)})`);
        assert.ok(page.opens.every((o) => o.ref === ref(a) && o.site === 'help'), `only its own item opens: ${JSON.stringify(page.opens)}`);
        assert.strictEqual(page.opens[0].seconds, 0, 'the open is sent at once (0 s)');
        assert.ok(page.opens.length <= 2, `one open and its close, no more: ${JSON.stringify(page.opens)}`);
        const home = await run((await t.get('/')).text);
        for (const s of home.document.querySelectorAll('.q-faq summary')) assert.strictEqual(s.querySelector('.ov-view-num')?.textContent, '87');
        // Media down: the places stay empty, never a 0.
        const down = await run((await t.get(a.path)).text, { down: true });
        assert.ok(down.asked.includes(ref(a)), 'it asked');
        for (const el of down.document.querySelectorAll('[data-ov-view-count]')) assert.strictEqual(el.textContent, '', 'an unknown number is no number');
        const ticket = await run((await t.get('/tickets', { as: kim })).text, { navLoader: '/shared/ov-views.js' });
        assert.deepStrictEqual(ticket.asked, [], 'a ticket page asks for no number');
        assert.deepStrictEqual(ticket.sent, [], 'a ticket page sends no view to Media, not even as it is left');
        assert.ok(!ticket.document.querySelector('.ov-view-count'), 'and shows none');

        // A crawler that runs scripts (Googlebot): Shared's navbar hands it ov-views.js as an empty script, so the page
        // itself loads the pinned copy, and the open reaches Media as Help's own sender's did before (Media counts bot
        // opens in the public number). Only on a page that opens an item, only for such a visitor, never twice.
        const served = (await t.get('/shared/navbar.js')).text;
        // The served copy is minified: `C&&(e.__ovCrawler=!0);const x=e=>C&&/\.js$/.test(e)?"data:text/javascript,":…`.
        assert.ok(/__ovCrawler\s*=\s*(?:true|!0)/.test(served) && /\/\\\.js\$\/\.test\(\w+\)\s*\?\s*["']data:text\/javascript,["']/.test(served),
            'the served navbar still marks a crawler and blanks its scripts (if not, this loader can go)');
        const BOT = 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
        const bot = await run((await t.get(a.path)).text, { crawler: true, navLoader: 'data:text/javascript,', ua: BOT });
        assert.strictEqual(bot.loaded.length, 1, 'the page loaded ov-views.js for the crawler');
        assert.ok(/^\/shared\/ov-views\.js(?:\?v=[0-9a-f]+)?$/.test(bot.loaded[0]), `the pinned copy beside the navbar: ${bot.loaded[0]}`);
        assert.ok(bot.opens.length >= 1, `the crawler's open reached Media (${JSON.stringify(bot.sent)})`);
        assert.ok(bot.opens.every((o) => o.ref === ref(a) && o.site === 'help'), `only its own item opens: ${JSON.stringify(bot.opens)}`);
        assert.strictEqual(bot.opens[0].seconds, 0, 'at once, as for a person');
        assert.ok(bot.opens.length <= 2, `one open and its close: ${JSON.stringify(bot.opens)}`);
        const botHome = await run((await t.get('/')).text, { crawler: true, navLoader: 'data:text/javascript,', ua: BOT });
        assert.ok(botHome.opens.some((o) => o.ref === 'help:page:home'), 'the home opens for a crawler too');
        // A person: the navbar loads the real copy itself, so the page adds none (no second sender).
        const person = await run((await t.get(a.path)).text, { navLoader: '/shared/ov-views.js' });
        assert.deepStrictEqual(person.loaded, [], 'no copy of its own for a person');
        // A crawler whose navbar loads the real copy (a later Shared that stops blanking): still none of its own.
        const realNav = await run((await t.get(a.path)).text, { crawler: true, navLoader: '/shared/ov-views.js', ua: BOT });
        assert.deepStrictEqual(realNav.loaded, [], 'never beside the navbar\'s real copy');
        // A private page opens nothing for a crawler either.
        const botTicket = await run((await t.get('/tickets', { as: kim })).text, { crawler: true, navLoader: 'data:text/javascript,', ua: BOT });
        assert.deepStrictEqual(botTicket.loaded, [], 'a ticket page loads no view client');
        assert.deepStrictEqual(botTicket.sent, [], 'and sends nothing');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
