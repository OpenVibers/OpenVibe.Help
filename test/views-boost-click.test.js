'use strict';
/**
 * Help's page-open tracker end to end with the real openvibe-shared/boost.js in linkedom: a real click swaps
 * <main> and fires Shared's ov:boost:load (the tracker reads the new main ref); prefetching never ends the active
 * visit; an aborted/superseded swap never emits a load for the abandoned page; a completed swap ends the old view
 * with its floored elapsed seconds and opens the new one.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { parseHTML, DOMParser } = require('linkedom');

const SITE = 'https://openvibe.help';
const BOOST = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'openvibe-shared', 'boost.js'), 'utf8');
const VIEWS = fs.readFileSync(path.join(__dirname, '..', 'server', 'render', 'views-client.js'), 'utf8');

function page(ref, body = '') {
    const attr = ref ? ` data-view-ref='${JSON.stringify(ref).replace(/'/g, '&#39;')}'` : '';
    return `<!doctype html><html><head><meta name="ov-boost" content="help@test"></head><body><main id="main" class="page"${attr}>${body}</main></body></html>`;
}

function makeEnv(initialRef, responders) {
    const { window: win, document } = parseHTML(page(initialRef, '<a id="sites" href="/sites">Sites</a><a id="question" href="/q">Question</a>'));
    // linkedom windows share a prototype, so OVBoost set on one window is visible on the next. Each scenario runs in
    // its own plain VM context (root) that delegates only event listeners to its own linkedom window.
    const root = {};
    root.window = root;
    root.document = document;
    const set = (key, value) => Object.defineProperty(root, key, { value, writable: true, configurable: true });
    set('DOMParser', DOMParser);
    set('URL', URL);
    set('AbortController', AbortController);
    set('CustomEvent', win.CustomEvent);
    set('navigator', {});
    set('sessionStorage', { _m: new Map(), getItem(k) { return this._m.has(k) ? this._m.get(k) : null; }, setItem(k, v) { this._m.set(k, String(v)); } });
    set('crypto', { getRandomValues(buf) { for (let i = 0; i < buf.length; i++) buf[i] = (i + 3) % 64; return buf; } });
    set('addEventListener', (...args) => win.addEventListener(...args));
    set('removeEventListener', (...args) => win.removeEventListener(...args));
    const clock = { now: 1_700_000_000_000 };
    set('Date', class extends Date { static now() { return clock.now; } });
    const timers = new Map();
    let seq = 1;
    set('setTimeout', (fn, ms) => { const id = seq++; timers.set(id, { due: clock.now + Math.max(0, Number(ms) || 0), fn }); return id; });
    set('clearTimeout', (id) => { timers.delete(id); });
    function tick(ms) {
        clock.now += ms;
        for (;;) {
            let pick = null;
            for (const [id, t] of timers) if (t.due <= clock.now && (!pick || t.due < pick.t.due)) pick = { id, t };
            if (!pick) break;
            timers.delete(pick.id);
            pick.t.fn();
        }
    }
    const location = { href: `${SITE}/`, origin: SITE, pathname: '/', search: '', hash: '', assigned: null, assign(u) { this.assigned = u; } };
    set('location', location);
    set('history', {
        scrollRestoration: 'auto',
        pushState(_s, _t, url) { const u = new URL(url, SITE); location.href = u.href; location.pathname = u.pathname; location.search = u.search; },
        replaceState() {},
    });
    set('scrollTo', () => {});
    const viewEvents = [];
    const pageFetches = [];
    const fetchImpl = (url, init = {}) => {
        const href = String(url);
        if (href.startsWith('https://openvibe.media/api/v1/views')) {
            for (const ev of JSON.parse(init.body).events) viewEvents.push({ ...ev });
            return Promise.resolve({ ok: true });
        }
        const u = new URL(href, SITE);
        pageFetches.push(u.pathname);
        const responder = responders && responders[u.pathname];
        if (responder) return responder(href, init);
        return Promise.resolve({
            ok: true, url: href, headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : '') },
            text: async () => page(u.pathname === '/sites' ? { service: 'help', kind: 'page', id: 'sites', site: 'help' } : { service: 'help', kind: 'question', id: '/q', site: 'help' }, u.pathname),
        });
    };
    set('fetch', fetchImpl);
    vm.runInNewContext(BOOST, root, { filename: 'boost.js' });
    vm.runInNewContext(VIEWS, root, { filename: 'views.js' });
    const controller = root.OVBoost.start({ main: '#main', prefix: 'ov', prefetch: true, fx: false, timeout: 2000 });
    return {
        win, document, root, controller, tick, viewEvents, pageFetches, clock, location,
        eventsFor(id) { return viewEvents.filter((e) => e.ref.id === id).map((e) => e.seconds); },
        click(selector) {
            const a = document.querySelector(selector);
            const ev = new win.Event('click', { bubbles: true, cancelable: true });
            ev.button = 0;
            a.dispatchEvent(ev);
        },
        prefetch(selector) {
            const a = document.querySelector(selector);
            a.dispatchEvent(new win.Event('mouseover', { bubbles: true, cancelable: true }));
        },
        mainRef() { return JSON.parse(document.getElementById('main').getAttribute('data-view-ref')); },
        pagehide() { win.dispatchEvent(new win.Event('pagehide')); },
        pageshow(persisted = false) { const ev = new win.Event('pageshow'); ev.persisted = persisted; win.dispatchEvent(ev); },
    };
}

const flush = async (n = 20) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

(async () => {
    // Real click after a prefetch: prefetch does not end Home; the swap fires ov:boost:load, ends Home at its
    // floored elapsed time, and starts Sites from the swapped main.
    {
        const h = makeEnv({ service: 'help', kind: 'page', id: 'home', site: 'help' });
        assert.deepStrictEqual(h.eventsFor('home'), [0]);
        h.prefetch('#sites');
        await flush();
        assert.deepStrictEqual(h.pageFetches, ['/sites'], 'hover prefetched the target page');
        h.tick(1900);
        assert.deepStrictEqual(h.eventsFor('home'), [0], 'prefetch alone never ends the active visit');
        h.click('#sites');
        await flush();
        assert.deepStrictEqual(h.pageFetches, ['/sites'], 'the click used the prefetched page');
        assert.deepStrictEqual(h.mainRef(), { service: 'help', kind: 'page', id: 'sites', site: 'help' });
        assert.deepStrictEqual(h.eventsFor('home'), [0, 1], 'Home ends at 1.9 s floored to 1 s when Sites is displayed');
        assert.deepStrictEqual(h.eventsFor('sites'), [0], 'Sites opens from the swapped main ref');
        h.pagehide();
    }

    // Click /sites while its swap is still pending, then click /q: the second swap completes and the first is
    // abandoned with no ov:boost:load for /sites; only the displayed page switch ends Home and opens Question.
    {
        let releaseSites;
        const h = makeEnv({ service: 'help', kind: 'page', id: 'home', site: 'help' }, {
            '/sites': () => new Promise((resolve) => {
                releaseSites = () => resolve({
                    ok: true, url: `${SITE}/sites`, headers: { get: (h2) => (h2.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : '') },
                    text: async () => page({ service: 'help', kind: 'page', id: 'sites', site: 'help' }, '/sites'),
                });
            }),
        });
        h.prefetch('#sites');
        await flush();
        h.tick(1000);
        h.click('#sites');                 // starts a swap that will remain pending
        await flush();
        h.tick(500);
        assert.deepStrictEqual(h.eventsFor('home'), [0], 'a pending/aborted swap does not end Home');
        h.click('#question');              // a newer click wins; /q answers at once
        await flush();
        assert.deepStrictEqual(h.mainRef(), { service: 'help', kind: 'question', id: '/q', site: 'help' });
        assert.deepStrictEqual(h.eventsFor('home'), [0, 1], 'Home ends only when Question is actually displayed (1.5 s -> 1 s)');
        assert.deepStrictEqual(h.eventsFor('/q'), [0], 'Question opens once');
        assert.deepStrictEqual(h.eventsFor('sites'), [], 'the abandoned Sites swap emits no open');
        releaseSites();
        await flush();
        assert.deepStrictEqual(h.eventsFor('sites'), [], 'the late /sites answer is ignored');
        assert.deepStrictEqual(h.mainRef(), { service: 'help', kind: 'question', id: '/q', site: 'help' }, 'the live page is unchanged');
        assert.ok(!h.pageFetches.includes('/q') || h.pageFetches.filter((p) => p === '/q').length === 1, 'one question fetch');
        h.pagehide();
    }

    console.log('Help views tracker with real Boost: click, prefetch, aborted/superseded swap and ov:boost:load pass');
})().catch((err) => { console.error(err); process.exit(1); });
