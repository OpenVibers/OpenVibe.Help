'use strict';
/**
 * Plan 111: the public /abuse page. It gives openvibe-shared/legal's abuse and copyright addresses, links
 * OpenVibe.Connect's /rules at the origin its Contracts manifest names, and shows the DMCA registration number and the
 * Public Suffix List entry only when config has them (off by default; a value of the wrong shape stays off). It makes
 * no coverage claim. It is in the sitemap, llms.txt and llms-full.txt, has a Markdown twin, and fits 320, 390 and
 * 1280 px with JavaScript off (the browser part is skipped without Chrome).
 *   node test/abuse-page.test.js
 */
const assert = require('assert');
const legal = require('openvibe-shared/legal');
const harness = require('openvibe-shared/browser-harness');
const contracts = require('openvibe-contracts');
const { load } = require('../server/config');
const { boot, check, done } = require('./helpers/boot');

const CONNECT = contracts.services.get('connect');
const RULES = `${CONNECT.publicOrigin}/rules`;
const BLOCK = ['https://openvibe.network/*', 'https://static.cloudflareinsights.com/*', 'https://fonts.googleapis.com/*',
    'https://fonts.gstatic.com/*', 'https://cdnjs.cloudflare.com/*'];

(async () => {
    await check('config: both are off by default, kept when well formed, off when not', async () => {
        assert.deepStrictEqual(load({}).abuse, { dmcaRegistration: '', pslEntry: '' });
        assert.deepStrictEqual(load({ HELP_DMCA_REGISTRATION: ' DMCA-1061234 ', HELP_PSL_ENTRY: 'OpenVibe.Link' }).abuse, { dmcaRegistration: 'DMCA-1061234', pslEntry: 'openvibe.link' });
        for (const [dmca, psl] of [['pending', 'yes'], ['DMCA-', 'openvibe'], ['<b>DMCA-1</b>', 'a b.link'], ['DMCA-12345<script>', 'x.link/"><script>']]) {
            assert.deepStrictEqual(load({ HELP_DMCA_REGISTRATION: dmca, HELP_PSL_ENTRY: psl }).abuse, { dmcaRegistration: '', pslEntry: '' }, `${dmca} / ${psl}`);
        }
    });

    const off = await boot();
    try {
        await check('/abuse, off by default: both addresses, the rules, no registration, no suffix line, no coverage', async () => {
            const r = await off.get('/abuse');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^text\/html/);
            assert.ok(legal.CONTACT_EMAIL && legal.CONTACT && legal.CONTACT !== legal.CONTACT_EMAIL);
            assert.ok(r.text.includes(`href="mailto:${legal.CONTACT_EMAIL}"`), 'the abuse address');
            assert.ok(r.text.includes(`href="mailto:${legal.CONTACT}"`), 'the copyright address');
            assert.ok(r.text.includes(`href="${RULES}"`), `the link to ${RULES}`);
            assert.ok(r.text.includes('href="/dmca"') && r.text.includes('href="/terms"'));
            assert.ok(!/DMCA-\d/.test(r.text), 'no registration number');
            assert.ok(!/Public Suffix|publicsuffix\.org|dmca\.copyright\.gov/i.test(r.text), 'no suffix line, no directory link');
            assert.ok(!/coverage|protected zones|every domain is checked/i.test(r.text), 'no coverage claim');
            assert.ok(!/<meta name="robots" content="[^"]*noindex/i.test(r.text), 'indexable');
        });

        await check('the sitemap, llms.txt and llms-full.txt list it, and its Markdown twin is the page', async () => {
            assert.ok((await off.get('/sitemap.xml')).text.includes('<loc>https://openvibe.help/abuse</loc>'));
            assert.ok((await off.get('/llms.txt')).text.includes('https://openvibe.help/abuse'));
            assert.ok((await off.get('/llms-full.txt')).text.includes('https://openvibe.help/abuse'));
            const twin = await off.get('/abuse.md');
            assert.strictEqual(twin.status, 200);
            assert.match(twin.headers.get('content-type'), /^text\/markdown/);
            assert.ok(twin.text.includes(legal.CONTACT_EMAIL) && twin.text.includes(legal.CONTACT) && twin.text.includes(RULES));
        });
    } finally { await off.close(); }

    const on = await boot({ env: { HELP_DMCA_REGISTRATION: 'DMCA-1061234', HELP_PSL_ENTRY: 'openvibe.link' } });
    try {
        await check('/abuse, set by the owner: the registration number and the suffix entry show, still no coverage', async () => {
            const r = await on.get('/abuse');
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes('<strong>DMCA-1061234</strong>'), 'the registration number');
            assert.ok(r.text.includes('https://dmca.copyright.gov/osp/'), 'where to look it up');
            assert.ok(r.text.includes('<code>openvibe.link</code> is on the <a href="https://publicsuffix.org/"'), 'the suffix entry');
            assert.ok(!/coverage|protected zones/i.test(r.text), 'no coverage claim');
            assert.ok((await on.get('/abuse.md')).text.includes('DMCA-1061234'), 'the twin says the same');
        });

        await check('the page fits 320, 390 and 1280 px with JavaScript off', async () => {
            if (!harness.findChrome()) { process.stdout.write('    (no Chrome: width check skipped)\n'); return; }
            const browser = await harness.launch();
            try {
                const context = await browser.newContext();
                for (const width of [320, 390, 1280]) {
                    const pg = await harness.openPage(browser, context, { width, height: 900, js: false, block: BLOCK });
                    await pg.goto(`${on.base}/abuse`, { quietMs: 20, maxMs: 1500, minMs: 30 });
                    const read = await pg.evaluate('({ vw: document.documentElement.clientWidth, sw: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth), h1: (document.querySelector("h1") || {}).textContent })');
                    assert.strictEqual(read.h1, 'Report abuse');
                    assert.ok(read.sw <= read.vw + 1, `${width} px: scrollWidth ${read.sw} > ${read.vw}`);
                    await pg.close();
                }
            } finally { await browser.close(); }
        });
    } finally { await on.close(); }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
