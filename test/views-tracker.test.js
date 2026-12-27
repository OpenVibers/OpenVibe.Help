'use strict';
/**
 * Help's page-open client (server/render/views-client.js) over the real pinned openvibe-shared ov-views.js: one visit
 * per displayed <main>. Boost swaps <main> without a load, so Home -> Sites -> Question -> Back ends each visit with its
 * own floored seconds and opens the next; an untracked <main> ends the old visit and opens none; leaving ends the visit
 * once; and a page restored from the back/forward cache is a fresh visit (0 s, then its own seconds), not Shared's
 * data-ov-view-open resuming the old one (0, 1, 2). Every event is what Shared really POSTs to Media.
 */
const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const VIEWS_JS = fs.readFileSync(require.resolve('openvibe-shared/ov-views'), 'utf8');
const SRC = '/shared/ov-views.js?v=test';
const CLIENT = fs.readFileSync(path.join(__dirname, '..', 'server', 'render', 'views-client.js'), 'utf8')
    .replace('__OV_VIEWS_SRC__', JSON.stringify(SRC));

function makeEnv({ shared = true, navLoader = '' } = {}) {
    let now = 1_700_000_000_000;
    let nextTimer = 1;
    const timers = new Map();
    const events = [];
    const listeners = { doc: [], win: [] };
    const attrs = { 'data-help-view-open': 'help:page:home' };
    const main = { nodeType: 1, getAttribute: (n) => (Object.prototype.hasOwnProperty.call(attrs, n) ? attrs[n] : null) };
    const head = [];
    const element = (tag) => {
        const a = {};
        const on = [];
        return {
            tagName: tag.toUpperCase(), nodeType: 1,
            get id() { return a.id || ''; }, set id(v) { a.id = String(v); },
            get src() { return a.src || ''; }, set src(v) { a.src = String(v); },
            getAttribute: (n) => (n in a ? a[n] : null), setAttribute: (n, v) => { a[n] = String(v); },
            addEventListener: (type, fn) => on.push({ type, fn }),
            fire: (type) => { for (const l of on.filter((x) => x.type === type)) l.fn({ type }); },
        };
    };
    const add = (list, type, fn, opts) => list.push({ type, fn, capture: opts === true || !!(opts && opts.capture), once: !!(opts && opts.once) });
    const remove = (list, type, fn) => { const i = list.findIndex((l) => l.type === type && l.fn === fn); if (i >= 0) list.splice(i, 1); };
    const document = {
        nodeType: 9, hidden: false, readyState: 'complete', body: null,
        head: { appendChild: (el) => head.push(el) },
        getElementById: (id) => (id === 'main' ? main : head.find((el) => el.id === id) || null),
        querySelectorAll: () => [],
        querySelector: () => null,
        createElement: element,
        addEventListener: (type, fn, opts) => add(listeners.doc, type, fn, opts),
        removeEventListener: (type, fn) => remove(listeners.doc, type, fn),
    };
    const storage = new Map();
    const window = {
        document,
        location: { hostname: 'openvibe.help' },
        navigator: {},
        sessionStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)) },
        crypto: { getRandomValues: (b) => { for (let i = 0; i < b.length; i++) b[i] = (i + 7) % 64; return b; } },
        // Answered at once, so Shared's one-POST-in-flight rule never holds a batch back in this synchronous run.
        fetch: (url, init) => {
            assert.strictEqual(url, 'https://openvibe.media/api/v1/views');
            for (const ev of JSON.parse(init.body).events) events.push(ev);
            return { then(ok) { ok({ ok: true }); } };
        },
        addEventListener: (type, fn, opts) => add(listeners.win, type, fn, opts),
        removeEventListener: (type, fn) => remove(listeners.win, type, fn),
    };
    const setTimeout = (fn, ms) => { const id = nextTimer++; timers.set(id, { due: now + Math.max(0, Number(ms) || 0), fn }); return id; };
    const clearTimeout = (id) => { timers.delete(id); };
    const context = { window, document, setTimeout, clearTimeout, Date: class extends Date { static now() { return now; } }, Math, JSON, Uint8Array, Map, Set, WeakMap, WeakSet, Promise, Number, String, Object, Array };
    Object.assign(window, { setTimeout, clearTimeout });
    context.globalThis = context;
    vm.createContext(context);
    // Browsers call capturing listeners on the window before the others (the DOM's at-target order).
    function dispatch(list, type, extra = {}) {
        const ev = { type, ...extra };
        for (const l of [...list.filter((x) => x.type === type && x.capture), ...list.filter((x) => x.type === type && !x.capture)]) {
            if (l.once) remove(list, type, l.fn);
            l.fn(ev);
        }
    }
    // Shared batches and POSTs every 2 s: send what it holds without moving the clock.
    function drain() {
        for (const [id, t] of [...timers]) if (/flushTimer = 0/.test(String(t.fn))) { timers.delete(id); t.fn(); }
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
    const runShared = () => vm.runInContext(VIEWS_JS, context, { filename: 'ov-views.js' });
    if (navLoader) { const s = element('script'); s.id = 'ov-views-loader'; s.setAttribute('src', navLoader); head.push(s); }
    if (shared) runShared();   // the navbar's copy came first
    vm.runInContext(CLIENT, context, { filename: 'views-client.js' });
    return {
        tick, drain, head, attrs, events, runShared,
        load(ref) { if (ref == null) delete attrs['data-help-view-open']; else attrs['data-help-view-open'] = ref; dispatch(listeners.doc, 'ov:boost:load'); },
        pagehide(persisted = false) { dispatch(listeners.win, 'pagehide', { persisted }); },
        pageshow(persisted = false) { dispatch(listeners.win, 'pageshow', { persisted }); },
        seconds(key) { drain(); return events.filter((e) => e.how === 'open' && `${e.ref.service}:${e.ref.kind}:${e.ref.id}` === key).map((e) => e.seconds); },
    };
}

(async () => {
    // persisted-pageshow-starts-fresh: leave Home after 1.2 s into the back/forward cache, come back, leave after 1 s.
    {
        const h = makeEnv();
        assert.deepStrictEqual(h.seconds('help:page:home'), [0], 'the page opens once');
        h.tick(1200);
        h.pagehide(true);
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 1], 'leaving into the cache ends the visit at its floored 1.2 s');
        h.pageshow(false);
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 1], 'a pageshow that is no restore opens nothing');
        h.pageshow(true);
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 1, 0], 'the restored page is a fresh visit');
        h.tick(1000);
        h.pagehide(true);
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 1, 0, 1], 'the restored visit ends with its own 1 s, not 2 s in all');
        h.tick(70000);
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 1, 0, 1], 'nothing of either visit fires in the cache');
        assert.ok(h.events.every((e) => e.ref.site === 'help' && typeof e.session === 'string'), 'site help, one session');
    }

    // Home -> Sites -> Question -> Back through Boost: each visit ends with its own seconds, no 5 s for a short one.
    {
        const h = makeEnv();
        h.tick(1900);
        h.load('help:page:sites');
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 1], 'home ends at 1.9 s floored, no 5 s timer');
        assert.deepStrictEqual(h.seconds('help:page:sites'), [0]);
        h.tick(1000);
        h.load('help:question:/a/openvibe.live/x');
        assert.deepStrictEqual(h.seconds('help:page:sites'), [0, 1]);
        assert.deepStrictEqual(h.seconds('help:question:/a/openvibe.live/x'), [0]);
        h.tick(1000);
        h.load('help:page:home');
        assert.deepStrictEqual(h.seconds('help:question:/a/openvibe.live/x'), [0, 1]);
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 1, 0], 'home opens again on Back');
        h.tick(1000);
        h.pagehide();
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 1, 0, 1]);
        assert.ok(!h.events.some((e) => e.seconds === 5), 'no short visit sent a 5 s open');
    }

    // An untracked main ends the visit and opens none; leaving ends a visit once; 5 s is reached, never rounded up.
    {
        const h = makeEnv();
        h.tick(4999);
        h.load(null);
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 4], '4.999 s is 4, never a rounded-up 5');
        h.tick(10000);
        assert.strictEqual(h.events.length, 2, 'nothing for the untracked page, no stale timer');
        h.load('help:page:home');
        h.tick(5000);
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 4, 0, 5], 'the 5 s event at the cutoff');
        h.pagehide();
        h.tick(70000);
        assert.deepStrictEqual(h.seconds('help:page:home'), [0, 4, 0, 5, 5], 'leaving ends it once');
    }

    // ov-views.js not there yet: the client loads the pinned copy itself, once, and opens when it has run.
    {
        const h = makeEnv({ shared: false });
        const added = h.head.filter((el) => el.tagName === 'SCRIPT');
        assert.strictEqual(added.length, 1, 'one copy');
        assert.strictEqual(added[0].id, 'ov-views-loader', 'under the navbar\'s id, so the navbar adds no second one');
        assert.strictEqual(added[0].getAttribute('src'), SRC);
        h.load('help:page:sites');
        assert.strictEqual(h.head.length, 1, 'a Boost move before it ran adds no second copy');
        h.runShared();
        added[0].fire('load');
        assert.deepStrictEqual(h.seconds('help:page:sites'), [0], 'the page on screen opens once Shared is there');
        assert.deepStrictEqual(h.seconds('help:page:home'), [], 'the page left before Shared ran is not opened late');
    }

    // A crawler: the navbar's loader is an empty data: script, so the client adds the real one beside it.
    {
        const h = makeEnv({ shared: false, navLoader: 'data:text/javascript,' });
        const own = h.head.find((el) => el.id === 'help-views-loader');
        assert.ok(own && own.getAttribute('src') === SRC, 'the pinned copy for a crawler');
        h.runShared();
        own.fire('load');
        assert.deepStrictEqual(h.seconds('help:page:home'), [0], 'a crawler\'s open reaches Media');
    }

    // The navbar's real copy is on its way: the client waits for it and adds none.
    {
        const h = makeEnv({ shared: false, navLoader: '/shared/ov-views.js?v=nav' });
        assert.strictEqual(h.head.length, 1, 'no copy of its own beside the navbar\'s');
        h.runShared();
        h.head[0].fire('load');
        assert.deepStrictEqual(h.seconds('help:page:home'), [0]);
    }

    console.log('Help views client: fresh visit after a back/forward-cache restore, one visit per main across Boost, floored seconds, loader cases passed');
})().catch((err) => { console.error(err); process.exit(1); });
