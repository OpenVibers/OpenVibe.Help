'use strict';
/**
 * Every page carries the openvibe-shared boost marker and self-starting script (plan T11), so a
 * same-site click swaps <main> in place without a reload. The marker names the layout's release,
 * which the app sets from openvibe-shared/release (a swap only happens between pages of the same
 * release; across a deploy it is a normal load), the boost tag names #main in data-main, and the
 * shared navbar's sign-in follows the current page through the {path} template.
 */
const assert = require('assert');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const { boot, check, done } = require('./helpers/boot');

const MARKER = /<meta name="ov-boost" content="(help@[0-9A-Za-z._+-]{1,64})">/;
const BOOST = /<script src="\/shared\/boost\.js\?v=[0-9a-f]{12}" data-main="#main" defer><\/script>/;

(async () => {
    const t = await boot();
    const user = t.network.addUser('kim');
    const release = (await t.get('/release.json')).json().release;

    await check('every rendered page carries the ov-boost marker (the app\'s release) and the data-main boost script', async () => {
        for (const p of ['/', '/updates']) {
            const r = await t.get(p);
            assert.strictEqual(r.status, 200, p);
            const m = r.text.match(MARKER);
            assert.ok(m, `${p}: no ov-boost marker`);
            assert.strictEqual(m[1], `help@${release}`, `${p}: the marker is not the app's release`);
            assert.match(r.text, BOOST, `${p}: no boost script with data-main`);
            assert.match(r.text, /<main id="main"/, `${p}: the page's main is not #main`);
        }
        const signedIn = await t.get('/updates', { as: user });
        assert.strictEqual(signedIn.status, 200);
        assert.match(signedIn.text, MARKER, '/updates signed in: no ov-boost marker');
        assert.match(signedIn.text, BOOST, '/updates signed in: no boost script');
    });

    await check('the home page head comes from openvibe-shared/shell with the same title, canonical, robots and JSON-LD', async () => {
        const r = await t.get('/');
        assert.strictEqual(r.status, 200);
        const head = r.text.slice(0, r.text.indexOf('</head>'));
        assert.strictEqual((r.text.match(/<title>/g) || []).length, 1, 'exactly one <title>');
        assert.ok(head.includes('<title>OpenVibe.Help: Answers, support and a way to reach people.</title>'), 'home title');
        assert.ok(head.includes('<link rel="canonical" href="https://openvibe.help/">'), 'canonical');
        assert.ok(head.includes('<meta name="robots" content="index, follow">'), 'robots');
        const ld = [...head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])['@type']);
        assert.deepStrictEqual(ld, ['WebSite', 'WebApplication', 'WebPage', 'FAQPage', 'Organization'], 'the home JSON-LD: the site, the app, the page and the questions it shows');
        const faq = [...head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).find((j) => j['@type'] === 'FAQPage');
        assert.ok(faq.mainEntity.length >= 8, 'a dozen questions, one per site in turn');
        const page = r.text.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        for (const q of faq.mainEntity) {
            assert.ok(page.includes(`<span>${q.name}</span>`), `the page shows "${q.name}"`);
            assert.ok(page.includes(q.acceptedAnswer.text), `and its answer, verbatim`);
        }
        assert.match(r.text, /<dl class="help-stats">[\s\S]*?answers<\/dt>/, 'the figures beside the hero');
        assert.match(r.text, /class="site-card-count">\d+ answers?</, 'each site card counts its answers');
        for (const tag of ['<meta property="og:title"', 'data-ov-icon="help"', '/css/app.css?v=', '/shared/theme-loader.js', '/shared/navbar.js', '/shared/footer.js', '<meta name="referrer"']) {
            assert.ok(head.includes(tag), `head has ${tag}`);
        }
    });

    await check('Shared hydrates exactly one server-rendered footer with the current Help page', async () => {
        for (const [path, options] of [['/'], ['/updates', { as: user }]]) {
            const page = await t.get(path, options);
            assert.strictEqual(page.status, 200, path);
            const { window, document } = parseHTML(page.text);
            const footer = document.querySelector('footer#ov-footer');
            assert.ok(footer && !footer.hasAttribute('data-ovf-live'), `${path}: a static footer before boot`);
            assert.strictEqual(document.querySelectorAll('#ov-footer').length, 1, path);
            const assets = [...document.querySelectorAll('script[src^="/shared/footer.js?"]')];
            assert.strictEqual(assets.length, 1, `${path}: one Shared footer script`);
            const asset = await t.get(assets[0].getAttribute('src'));
            assert.strictEqual(asset.status, 200, path);

            // Run the mounted page's inline boot and actual deferred footer. Unrelated app
            // runtimes and layout APIs do not participate in this footer contract.
            const deferred = [];
            const sandbox = vm.createContext({
                document, URL, URLSearchParams, location: new URL(path, 'https://openvibe.help'),
                addEventListener: window.addEventListener.bind(window),
                setTimeout: (fn, ms) => { if (!ms) deferred.push(fn); },
                OpenVibeNavbar: { init() {} }, OVWebRuntime: { create: () => ({ boot() {} }) },
            });
            sandbox.window = sandbox;
            for (const script of document.querySelectorAll('script:not([src]):not([type])')) vm.runInContext(script.textContent, sandbox);
            vm.runInContext(asset.text, sandbox, { filename: 'served /shared/footer.js' });
            let calls = 0;
            const init = sandbox.OpenVibeFooter.init;
            sandbox.OpenVibeFooter.init = (config) => { calls++; return init(config); };
            document.dispatchEvent(new window.Event('DOMContentLoaded'));
            window.dispatchEvent(new window.Event('DOMContentLoaded'));
            for (const boot of deferred) boot();

            assert.strictEqual(calls, 1, `${path}: the page boots the footer once`);
            assert.strictEqual(document.querySelectorAll('#ov-footer[data-ovf-live]').length, 1, path);
            assert.strictEqual(document.querySelector('#ov-footer'), footer, `${path}: Shared hydrates the existing footer`);
            const report = new URL(footer.querySelector('[data-ov-report]').getAttribute('href'));
            assert.strictEqual(report.pathname, '/tickets/new');
            assert.strictEqual(report.searchParams.get('site'), 'openvibe.help');
            assert.strictEqual(report.searchParams.get('page'), `https://openvibe.help${path}`);
        }
    });

    await check('the navbar config uses the {path} login template, not the path baked in', async () => {
        const r = await t.get('/updates');
        assert.match(r.text, /"loginUrl":"\/auth\/login\?next=\{path\}"/);
        assert.ok(!/"loginUrl":"\/auth\/login\?next=%2F/.test(r.text), 'loginUrl still has the current path baked in');
    });

    await check('the home page shows the service name and the tagline server-side, with no local path', async () => {
        const r = await t.get('/');
        assert.strictEqual(r.status, 200, r.text.slice(0, 300));
        assert.match(r.headers.get('content-type'), /^text\/html/);
        assert.ok(r.text.includes('OpenVibe.Help'), 'the service name is on the page');
        assert.ok(r.text.includes('Answers, support and a way to reach people.'), 'the tagline is on the page');
        assert.ok(r.text.includes('/shared/showcase.css'), 'the showcase stylesheet');
        assert.ok(!r.text.includes('/home/') && !r.text.includes('/mnt/'), 'no local filesystem path on the page');
    });

    await check('public help pages name what they show on main and open it through Shared\'s OpenVibeViews.open, one visit per main', async () => {
        const mainTag = (text) => (/<main id="main"[^>]*>/.exec(text) || [''])[0];
        const mainRef = (text) => {
            const m = / data-help-view-open="([^"]*)"/.exec(mainTag(text));
            return m ? m[1] : null;
        };
        const client = require('fs').readFileSync(require('path').join(__dirname, '..', 'server', 'render', 'views-client.js'), 'utf8');
        const home = await t.get('/');
        assert.ok(!home.text.includes('data-view-ref'), 'the old ref is gone');
        // Not Shared's own data-ov-view-open: Shared resumes that open after a back/forward-cache restore (no fresh
        // visit) and would open the page a second time beside Help's client.
        assert.ok(!/data-ov-view-open/.test(mainTag(home.text)), 'main carries no marker Shared would open by itself');
        assert.ok(home.text.includes(client.split('__OV_VIEWS_SRC__')[0]), 'the views client is inline on the page');
        assert.ok(!home.text.includes('__OV_VIEWS_SRC__'), 'with the pinned ov-views.js filled in');
        assert.ok(/SRC="\/shared\/ov-views\.js(?:\?v=[0-9a-f]+)?"/.test(home.text), 'the pinned /shared copy');
        assert.ok(home.text.includes('V.open(r)'), 'opens go through Shared\'s OpenVibeViews.open');
        assert.ok(!home.text.includes('openvibe.media/api/v1/views'), 'the page posts no view itself');
        assert.ok(!/<script src="\/shared\/ov-views\.js/.test(home.text), 'no extra script tag in the page');
        assert.strictEqual(mainRef(home.text), 'help:page:home');
        assert.ok(home.text.includes('data-ov-view="help:site:openvibe.live"'));
        assert.strictEqual(mainRef((await t.get('/sites')).text), 'help:page:sites');
        assert.strictEqual(mainRef((await t.get('/sites/openvibe.live')).text), 'help:site:openvibe.live');
        const article = t.ctx.catalog.articles[0];
        assert.ok(article, 'the catalog has questions');
        assert.strictEqual(mainRef((await t.get(article.path)).text), `help:question:${article.path}`);
        assert.strictEqual(mainRef((await t.get('/search?q=live')).text), 'help:page:search');
        assert.strictEqual(mainRef((await t.get('/search')).text), 'help:page:search', 'a bare search opens too (the client loads ov-views.js itself)');
        // Signed-in private pages (tickets) and a missing question are not counted as public views.
        const privatePage = await t.get('/tickets', { as: user });
        assert.strictEqual(mainRef(privatePage.text), null, 'tickets carry no view ref');
        assert.ok(privatePage.text.includes(client.split('__OV_VIEWS_SRC__')[0]), 'the client is there, so a Boost move to a public page still opens it');
        assert.ok(!privatePage.text.includes('data-ov-view'), 'tickets stay out of the view store');
        const missing = await t.get('/a/openvibe.live/no-such-question-here');
        assert.strictEqual(missing.status, 404);
        assert.ok(!missing.text.includes('data-ov-view'), 'a 404 is no view');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
