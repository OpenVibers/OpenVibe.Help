'use strict';
/**
 * M7-2 audit (owner, 12-20) on openvibe.help: measured live at 390+1280 dark/light.
 *   - inline <code> inside the small provenance line rendered at 11.97px (.88em of .85rem);
 *   - breadcrumb links measured 19px tall to a finger;
 *   - the one-account network groups' glyphs are hard-sized 14px inline SVGs beside 18-24px words.
 * All three are this site's own app.css rules (the stretched related-question cards already give the
 * whole card as the target, so their 26px link boxes are not findings).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');

assert.ok(/code \{ font-size: max\(\.75rem, \.88em\); \}/.test(css), 'inline code never below 12px');
assert.ok(/\.crumbs a \{ display: inline-flex; align-items: center; min-height: 44px; \}/.test(css), 'breadcrumb links are 44px to a finger');
assert.ok(/@media \(pointer: coarse\) \{[\s\S]*?\.crumbs a \{/.test(css), 'the breadcrumb target is touch-only (nothing moves with a mouse)');
assert.ok(/\.sc-onenet-jump svg \{ width: 20px; height: 20px; \}/.test(css), 'network jump glyphs at 20px beside their words (round 2: the jump nav, not the already-20px group headings)');

// Rendered size (round 2): the static rule above once targeted .sc-onenet-groups svg — the group headings,
// whose glyphs were already 20px — while the eight jump-nav glyphs (kindGlyph(...,14) in the shared markup)
// stayed 14px. Measure the real home page in Chrome so the test fails if the glyphs render small again.
(async () => {
    const harness = require('openvibe-shared/browser-harness');
    if (!harness.findChrome()) { console.log('help-audit-fixes: code floor 12px, breadcrumbs 44px, jump glyph rule (rendered check skipped: no Chrome)'); return; }
    const { boot } = require('./helpers/boot');
    const BLOCK = ['https://openvibe.network/*', 'https://static.cloudflareinsights.com/*', 'https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*', 'https://cdnjs.cloudflare.com/*'];
    const t = await boot();
    let browser = null;
    try {
        browser = await harness.launch();
        const context = await browser.newContext();
        for (const width of [390, 1280]) {
            const pg = await harness.openPage(browser, context, { width, height: 900, js: false, block: BLOCK });
            await pg.goto(t.base + '/', { quietMs: 20, maxMs: 3000, minMs: 30 });
            const sizes = await pg.evaluate(`[...document.querySelectorAll('.sc-onenet-jump svg')].map((s) => { const r = s.getBoundingClientRect(); return [r.width, r.height]; })`);
            assert.ok(Array.isArray(sizes) && sizes.length >= 1, `${width}px: jump glyphs present (${JSON.stringify(sizes)})`);
            for (const [w, hgt] of sizes) assert.ok(Math.abs(w - 20) <= 0.6 && Math.abs(hgt - 20) <= 0.6, `${width}px: every jump glyph renders 20x20 (got ${w}x${hgt})`);
            await pg.goto(t.base + '/sites', { quietMs: 20, maxMs: 3000, minMs: 30 });
            const fold = await pg.evaluate(`(() => {
                const details = document.querySelector('#sites-source');
                const summary = details.querySelector('summary');
                const icon = summary.querySelector('svg');
                const { width, height } = icon.getBoundingClientRect();
                summary.click();
                return { width, height, label: summary.textContent.trim(), open: details.open };
            })()`);
            assert.deepStrictEqual(fold, { width: 20, height: 20, label: 'Source and version', open: true },
                `${width}px: the source disclosure has a 20px chevron and opens`);
            await pg.close();
        }
        console.log('help-audit-fixes: code floor 12px, breadcrumbs 44px to a finger, jump glyphs render 20px at 390+1280');
    } finally {
        if (browser) await browser.close().catch(() => {});
    }
    process.exit(0);
})().catch((e) => { process.stderr.write(String(e && e.stack || e) + '\n'); process.exit(1); });
