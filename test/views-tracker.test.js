'use strict';
/**
 * Help page-open tracker (server/render/views-client.js): one disposable tracker per displayed <main>. Boost swaps <main>
 * without a page load, so Home -> Sites -> Question -> Back must end each previous visit with its real elapsed
 * seconds and start the new one; a short visit must never leave a timer that reports 5 s; aborted/prefetched
 * navigation must not end the active visit; switching to an untracked <main> ends the old visit and starts none.
 */
const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeEnv(blockStorage = false) {
    let now = 1_700_000_000_000;
    let nextTimer = 1;
    const timers = new Map();
    const events = [];
    const docListeners = new Map();
    const winListeners = new Map();
    const attrs = { 'data-view-ref': JSON.stringify({ service: 'help', kind: 'page', id: 'home', site: 'help' }) };
    const main = {
        getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
    };
    const storage = new Map();
    const document = {
        hidden: false,
        readyState: 'complete',
        getElementById: (id) => (id === 'main' ? main : null),
        addEventListener: (type, fn) => { if (!docListeners.has(type)) docListeners.set(type, []); docListeners.get(type).push(fn); },
        removeEventListener: (type, fn) => { const a = docListeners.get(type) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
    };
    const window = {
        document,
        location: { hostname: 'openvibe.help' },
        navigator: {},
        sessionStorage: blockStorage ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } } : { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)) },
        crypto: { getRandomValues: (buf) => { for (let i = 0; i < buf.length; i++) buf[i] = (i + 7) % 64; return buf; } },
        setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { due: now + Math.max(0, Number(ms) || 0), fn }); return id; },
        clearTimeout: (id) => { timers.delete(id); },
        fetch: (url, opts) => {
            const body = JSON.parse(opts.body);
            for (const ev of body.events) events.push({ url, ...ev });
            return Promise.resolve({ ok: true });
        },
        addEventListener: (type, fn) => { if (!winListeners.has(type)) winListeners.set(type, []); winListeners.get(type).push(fn); },
        removeEventListener: (type, fn) => { const a = winListeners.get(type) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
    };
    function dispatch(map, type, extra = {}) {
        for (const fn of [...(map.get(type) || [])]) fn({ type, ...extra });
    }
    function tick(ms) {
        const target = now + ms;
        for (;;) {
            let best = null;
            for (const [id, t] of timers) if (t.due <= target && (!best || t.due < best.t.due || (t.due === best.t.due && id < best.id))) best = { id, t };
            if (!best) break;
            timers.delete(best.id);
            now = best.t.due;
            best.t.fn();
        }
        now = target;
    }
    function setRef(value) {
        if (value == null) delete attrs['data-view-ref'];
        else attrs['data-view-ref'] = JSON.stringify(value);
    }
    function ref(kind, id) { return { service: 'help', kind, id, site: 'help' }; }
    function state() { return { now, timers, events, main, document, window, attrs }; }
    const context = { window, document, Date: { now: () => now }, Math, JSON, Uint8Array, setTimeout: window.setTimeout, clearTimeout: window.clearTimeout };
    context.globalThis = context;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'server', 'render', 'views-client.js'), 'utf8'), context, { filename: 'views.js' });
    return {
        state, tick, ref, setRef,
        load(value) { setRef(value); dispatch(docListeners, 'ov:boost:load'); },
        before() { dispatch(docListeners, 'ov:boost:before'); },
        pagehide() { dispatch(winListeners, 'pagehide'); },
        pageshow(persisted = false) { dispatch(winListeners, 'pageshow', { persisted }); },
        pageEvents(id) { return events.filter((e) => e.ref.id === id).map((e) => e.seconds); },
    };
}

(async () => {
    // Home -> Sites -> Question -> Back: each tracker stops with its own elapsed seconds; no short 5-second open.
    {
        const h = makeEnv();
        assert.deepStrictEqual(h.pageEvents('home'), [0], 'initial main opens once');
        h.tick(1900);
        h.load(h.ref('page', 'sites'));
        assert.deepStrictEqual(h.pageEvents('home'), [0, 1], 'home stops at its real 1.9 s (floored to 1 s), no 5 s timer');
        assert.deepStrictEqual(h.pageEvents('sites'), [0], 'sites opens once');
        h.tick(1000);
        h.load(h.ref('question', '/'));
        assert.deepStrictEqual(h.pageEvents('sites'), [0, 1], 'sites stops at 1 s');
        assert.deepStrictEqual(h.pageEvents('/'), [0]);
        h.tick(1000);
        h.load(h.ref('page', 'home'));
        assert.deepStrictEqual(h.pageEvents('/'), [0, 1], 'question stops at 1 s');
        assert.deepStrictEqual(h.pageEvents('home'), [0, 1, 0], 'home re-opens on Back');
        h.tick(1000);
        h.pagehide();
        assert.ok(!h.state().events.some((e) => e.seconds === 5), 'no tracker ever sent a 5-second open for these short visits');
    }

    // Switching to an untracked page ends the active visit and starts none.
    {
        const h = makeEnv();
        h.tick(1200);
        h.load(null);
        assert.deepStrictEqual(h.pageEvents('home'), [0, 1], 'the old view ends when the untracked page is shown');
        assert.strictEqual(h.state().events.length, 2, 'no new open for the untracked page');
        h.tick(10000);
        assert.strictEqual(h.state().events.length, 2, 'no stale timer fires after the switch');
    }

    // A started/aborted boost navigation (before, no load) and a prefetched page do not end the active visit.
    {
        const h = makeEnv();
        h.load(h.ref('page', 'sites'));
        h.tick(1000);
        h.before();                         // navigation started, not committed
        h.state().window.fetch('/prefetched-page', { body: JSON.stringify({ events: [] }) });
        h.tick(4000);
        assert.deepStrictEqual(h.pageEvents('sites'), [0, 5], 'the active visit kept timing through the aborted move');
        h.load(h.ref('question', '/'));
        assert.deepStrictEqual(h.pageEvents('sites'), [0, 5, 5], 'the visit ends only when the new main is displayed');
        assert.deepStrictEqual(h.pageEvents('/'), [0]);
    }

    // pagehide still ends the active visit once; timers are cleared.
    {
        const h = makeEnv();
        h.tick(1300);
        h.pagehide();
        assert.deepStrictEqual(h.pageEvents('home'), [0, 1]);
        h.tick(10000);
        assert.deepStrictEqual(h.pageEvents('home'), [0, 1], 'no open after pagehide');
    }

    // Floor the elapsed time on exit on both sides of the 5 s cutoff.
    {
        const h = makeEnv();
        h.tick(4999);
        h.load(null);
        assert.deepStrictEqual(h.pageEvents('home'), [0, 4], '4.999 visible seconds report 4, never a rounded-up 5');
        h.load(h.ref('page', 'home'));
        h.tick(5000);
        assert.deepStrictEqual(h.pageEvents('home'), [0, 4, 0, 5], 'the 5 s event fires at the cutoff, not before');
        h.pagehide();
        assert.deepStrictEqual(h.pageEvents('home'), [0, 4, 0, 5, 5]);
    }

    // A persisted pageshow (browser Back from bfcache) re-arms the current main even after pagehide stopped it.
    {
        const h = makeEnv();
        h.tick(1200);
        h.pagehide();
        assert.deepStrictEqual(h.pageEvents('home'), [0, 1]);
        h.pageshow(false);
        assert.deepStrictEqual(h.pageEvents('home'), [0, 1], 'non-persisted pageshow does not duplicate the open');
        h.pageshow(true);
        assert.deepStrictEqual(h.pageEvents('home'), [0, 1, 0], 'persisted pageshow starts a fresh tracker');
        h.tick(1000);
        h.pagehide();
        assert.deepStrictEqual(h.pageEvents('home'), [0, 1, 0, 1], 'the restored visit ends with its own elapsed time');
    }

    // Storage blocked: the initial open and the 5 s/pagehide dwell updates keep one per-page session id.
    {
        const h = makeEnv(true);
        assert.deepStrictEqual(h.pageEvents('home'), [0]);
        h.tick(5000);
        h.pagehide();
        const sessions = new Set(h.state().events.map((e) => e.session));
        assert.strictEqual(sessions.size, 1, 'no storage still means one session id for this page');
        const [session] = [...sessions];
        assert.ok(session && session.length >= 16, 'a fallback id is still generated');
        assert.ok(session !== 'undefined' && !session.includes('NaN'));
    }

    console.log('Help views tracker: one disposable tracker per main, floored elapsed seconds, ov:boost, blocked-storage session, aborted/prefetch and persisted-pageshow cases passed');
})().catch((err) => { console.error(err); process.exit(1); });
