'use strict';
/**
 * Plan 39 (SEARCH-04): the Help answer page's fold, "Where this answer comes from", has a disclosure arrow that must
 * stay a small fixed size and never dominate its panel. The shared kit draws it as an SVG with no width or height of
 * its own, so its size used to depend on the shared kit.css alone: on /sites, without it, the arrow measured 358 px
 * wide at 390 px (12-20). Help's own app.css now fixes it at 20 px.
 *
 * Measured in Chrome on a real answer page at 390 and 1280 px, with the shared kit.css loaded and with it blocked
 * (late or failed), so the test fails if the arrow ever depends on that one file again.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
assert.ok(/\.ovk-fold > summary > svg\.ovk-i \{[^}]*width: 20px; height: 20px;/.test(css), 'app.css fixes the fold arrow at 20 px');

(async () => {
    const harness = require('openvibe-shared/browser-harness');
    if (!harness.findChrome()) { console.log('answer-fold-icon: app.css rule present (rendered check skipped: no Chrome)'); return; }
    const { boot } = require('./helpers/boot');
    const OUTSIDE = ['https://openvibe.network/*', 'https://static.cloudflareinsights.com/*', 'https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*', 'https://cdnjs.cloudflare.com/*'];
    const t = await boot();
    let browser = null;
    try {
        const home = await t.get('/');
        const m = /href="(\/a\/[^"/]+\/[^"]+)"/.exec(home.text);
        assert.ok(m, 'the home links at least one answer page');
        const answer = m[1];
        const r = await t.get(answer);
        assert.strictEqual(r.status, 200, `${answer} answers 200`);
        assert.ok(r.text.includes('id="answer-source"'), 'the answer page carries its source fold');

        browser = await harness.launch();
        const context = await browser.newContext();
        for (const kit of ['loaded', 'blocked']) {
            for (const width of [390, 1280]) {
                const block = kit === 'blocked' ? [...OUTSIDE, '*/shared/kit.css*'] : OUTSIDE;
                const pg = await harness.openPage(browser, context, { width, height: 900, js: false, block });
                await pg.goto(t.base + answer, { quietMs: 20, maxMs: 3000, minMs: 30 });
                const got = await pg.evaluate(`(() => {
                    const details = document.querySelector('#answer-source');
                    const summary = details.querySelector('summary');
                    const icon = summary.querySelector('svg');
                    const i = icon.getBoundingClientRect(), p = details.getBoundingClientRect(), s = summary.getBoundingClientRect();
                    const label = summary.textContent.trim();
                    summary.click();
                    return { w: i.width, h: i.height, panelW: p.width, summaryH: s.height, label, open: details.open,
                        fill: getComputedStyle(icon).fill, scroll: document.documentElement.scrollWidth > window.innerWidth };
                })()`);
                const where = `${width}px, kit.css ${kit}`;
                assert.ok(Math.abs(got.w - 20) <= 0.6 && Math.abs(got.h - 20) <= 0.6, `${where}: the arrow is 20x20 (got ${got.w}x${got.h})`);
                assert.ok(got.w <= got.panelW * 0.1, `${where}: the arrow takes at most a tenth of its ${got.panelW}px panel (got ${got.w}px)`);
                assert.ok(got.summaryH <= 64, `${where}: the fold's row stays one short row (got ${got.summaryH}px)`);
                assert.strictEqual(got.fill, 'none', `${where}: the arrow is drawn as a line, not a filled shape`);
                assert.strictEqual(got.label, 'Where this answer comes from', `${where}: the fold keeps its words`);
                assert.strictEqual(got.open, true, `${where}: the fold opens`);
                assert.strictEqual(got.scroll, false, `${where}: no sideways scroll`);
                await pg.close();
            }
        }
        console.log('answer-fold-icon: the answer fold arrow is 20x20 at 390 and 1280 px, with and without the shared kit.css');
    } finally {
        if (browser) await browser.close().catch(() => {});
    }
    process.exit(0);
})().catch((e) => { process.stderr.write(String(e && e.stack || e) + '\n'); process.exit(1); });
