'use strict';
// Size budgets for openvibe.help's home page (roadmap WS-T task 1, openvibe-shared/perf-budget): the
// server as it runs (a fresh database), measured without a browser. Budgets sit about 10% above the
// 2026-10-08 measurement (see below); raising one is a decision to state in the commit.
//   node test/perf-budget.test.js
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { measure, check, format } = require('openvibe-shared/perf-budget');

// Budgets are set from the numbers measured on 2026-10-08 (the real ones, fresh database), rounded up with about 10%
// headroom; file counts are the measured counts and external files stay at 0.
//
// The CSS budget moved with the product: the home page is now the help centre (a search box, the questions the
// sites answer, the site grid, the ticket form), so app.css grew by the styles those need — 6.0 KB of app.css
// against 11.6 KB of the shared showcase.css. Raised 2026-10-08 from 16.5/4.1 to 18.5/4.5 for a measured
// 17.5/4.3. The HTML budget did NOT move: those pages fit in the skeleton home page's 24.9 KB budget with room.
// 2026-11-08: openvibe-shared v4.152.0; CI measured JS 356.6 KB raw / 85.0 KB brotli.
// 2026-11-08: openvibe-shared v4.150.0; CI measured JS 353.9 KB raw / 84.4 KB brotli.
// 2026-11-08: openvibe-shared v4.149.0; CI measured JS 352.9 KB raw / 84.2 KB brotli.
const BUDGETS = {
    htmlRawKB: 115, // 115 openvibe-shared v4.531.0 (2026-12-26: measured 114.9, raised by pin-bump from 114); 114 openvibe-shared v4.518.0 (2026-12-25: measured 113.6, raised by pin-bump from 113.5); 113.5 openvibe-shared v4.492.0 (2026-12-23: measured 113.3, raised by pin-bump from 112.5); 112.5 openvibe-shared v4.479.0 (2026-12-21: measured 112.5, raised by pin-bump from 110); 110: 2026-12-19 page-open view tracker inlined (disposable per main across Boost) and visible card view refs (measured 109.6); 104: 2026-12-17 RSS and Atom feed links in the home head (measured 103.2 at the 4.462.0 pin); 103 openvibe-shared v4.422.0 (2026-12-13: measured 103, raised by pin-bump from 100); 100 openvibe-shared v4.405.0 (2026-12-11: measured 99.9, raised by pin-bump from 99); 99 openvibe-shared v4.345.0 (2026-11-28: measured 98.6, raised by pin-bump from 98.5); 98.5 openvibe-shared v4.336.0 (2026-11-21: measured 98.2, raised by pin-bump from 97.5); 97.5 openvibe-shared v4.291.0 (2026-11-17: measured 97.4, raised by pin-bump from 91); 91 openvibe-shared v4.285.0 (2026-11-16: measured 90.9, raised by pin-bump from 90.5); 90.5 openvibe-shared v4.256.0 (2026-11-14: measured 90.4, raised by pin-bump from 74); 74 openvibe-shared v4.249.0 (2026-11-14: measured 73.8, raised by pin-bump from 73.5); 73.5 openvibe-shared v4.227.0 (2026-11-12: measured 73.1, raised by pin-bump from 73); 73 openvibe-shared v4.202.0 (2026-11-11: measured 72.7, raised by pin-bump from 71); 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 65.6 with the short home (2026-10-30: the site list is one pick block, a chip per site, and the parts a reader rarely needs are folds); 55.6 with openvibe-shared 4.53.0: the footer's columns fold on phones (2026-10-30); 50.5 with the Part of OpenVibe section (Shared 4.13, 2026-10-26); measured 45.7 on 2026-10-22: the 12 popular questions now carry their answers inline (and as FAQPage data), plus the hero's figures; 35.7 with 40 sites in the catalog (contracts 0.186.0, 2026-10-15); 32.6 on 2026-10-08 (the home page: hero, search, popular questions, the site cards with one line each, contact)
    htmlBrotliKB: 21, // 21 openvibe-shared v4.531.0 (2026-12-26: measured 20.6, raised by pin-bump from 20.5); 20.5 openvibe-shared v4.479.0 (2026-12-21: measured 20.1, raised by pin-bump from 20); 20: 2026-12-19 page-open view tracker inlined and visible card view refs (measured 19.7); 18.5 openvibe-shared v4.422.0 (2026-12-13: measured 18.1, raised by pin-bump from 18); 18 openvibe-shared v4.405.0 (2026-12-11: measured 17.6, raised by pin-bump from 17.5); 17.5 openvibe-shared v4.291.0 (2026-11-17: measured 17.2, raised by pin-bump from 17); 17 openvibe-shared v4.256.0 (2026-11-14: measured 16.7, raised by pin-bump from 15.5); 15.5 openvibe-shared v4.202.0 (2026-11-11: measured 15.3, raised by pin-bump from 15); 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 14.7: measured 14.2 with openvibe-shared 4.161.0, plus room for 4.162.0–4.163.0, 2026-11-09
    jsFiles: 7, // 7 openvibe-shared v4.583.0 (2026-12-30: measured 7, raised by pin-bump from 6); 6 openvibe-shared v4.576.0 (2026-12-29: measured 6, raised by pin-bump from 5); 5 (theme-loader, web-runtime, navbar, footer, boost: openvibe-shared/shell)
    jsRawKB: 394.5, // 394.5: measured 394.1 with openvibe-shared 4.197.0 (2026-11-10: the menu's row of places, the You tab's row, the Sign in mark, the tooltip); 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 376.4: measured 376.3 KB raw with openvibe-shared 4.186.0 (2026-11-10: the mark's Working and Thinking states, the Dock and the menu as one sheet, bare controls styled by the loader); 375.1: measured 367.1 with openvibe-shared 4.161.0, plus room for 4.162.0–4.163.0, 2026-11-09
    jsBrotliKB: 94, // 2026-11-11: openvibe-shared 4.190.0 (the site name's dropdown, the footer's online strip, the balances pill); 89.8: measured 89.7 KB brotli with openvibe-shared 4.186.0 (2026-11-10: the mark's Working and Thinking states, the Dock and the menu as one sheet, bare controls styled by the loader); 89.5: measured 87.5 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssFiles: 5, // 5 openvibe-shared v4.576.0 (2026-12-29: measured 5, raised by pin-bump from 3); 3 openvibe-shared v4.547.0 (2026-12-27: measured 3, raised by pin-bump from 2); 2 (app.css + the cached /shared/showcase.css)
    cssRawKB: 109.5, // 109.5 openvibe-shared v4.604.0 (2027-01-02: measured 109.1, raised by pin-bump from 109); 109 openvibe-shared v4.600.0 (2027-01-01: measured 108.9, raised by pin-bump from 108.5); 108.5 openvibe-shared v4.598.0 (2027-01-01: measured 108.1, raised by pin-bump from 108); 108 openvibe-shared v4.576.0 (2026-12-29: measured 107.7, raised by pin-bump from 99); 99 openvibe-shared v4.559.0 (2026-12-28: measured 98.8, raised by pin-bump from 97.5); 97.5 openvibe-shared v4.554.0 (2026-12-27: measured 97.2, raised by pin-bump from 97); 97 the ticket page's title, avatar and staff state buttons (2026-12-27, #593: measured 96.8); 96.5 openvibe-shared v4.549.0 (2026-12-27: measured 96.5, raised by pin-bump from 96); 96 openvibe-shared v4.547.0 (2026-12-27: measured 95.7, raised by pin-bump from 69.5); 69.5 the view counts on question cards (2026-12-26: measured 69); 68.5 openvibe-shared v4.518.0 (2026-12-25: measured 68.2, raised by pin-bump from 68); 68 openvibe-shared v4.515.0 (2026-12-24: measured 67.9, raised by pin-bump from 67.5); 67.5 the guest ticket form and page (2026-12-23: measured 67.1, a ticket without an account); 67 openvibe-shared v4.439.0 (2026-12-15: measured 66.6, raised by pin-bump from 66.5); 66.5 the related-question cards as links (2026-12-09: measured 66.2, UI note #409); 66 openvibe-shared v4.345.0 (2026-11-28: measured 65.6, raised by pin-bump from 65.5); 65.5 rule-201 page top (Help #310, 2026-11-18: measured 65.2, raised from 65); 65 openvibe-shared v4.291.0 (2026-11-17: measured 65, raised by pin-bump from 58); 58 openvibe-shared v4.284.0 (2026-11-16: measured 57.7, raised by pin-bump from 57.5); 57.5 openvibe-shared v4.256.0 (2026-11-14: measured 57.3, raised by pin-bump from 56.5); 56.5 the phone fold row (2026-11-14, #314: measured 56.1); 55 openvibe-shared v4.248.0 (2026-11-14: measured 55, raised by pin-bump from 53); 53 openvibe-shared v4.229.0 (2026-11-12: measured 52.6, raised by pin-bump from 48.7); 48.7: measured 43.7 with openvibe-shared 4.161.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssBrotliKB: 20.5, // 20.5 openvibe-shared v4.576.0 (2026-12-29: measured 20.2, raised by pin-bump from 18.5); 18.5 openvibe-shared v4.559.0 (2026-12-28: measured 18.1, raised by pin-bump from 18); 18 openvibe-shared v4.547.0 (2026-12-27: measured 17.6, raised by pin-bump from 12.8); 12.8 the view counts on question cards (2026-12-26: measured 12.6); 12.5 the related-question cards as links (2026-12-09: measured 12.1, UI note #409); 12 openvibe-shared v4.291.0 (2026-11-17: measured 11.9, raised by pin-bump from 10.6); 10.6: measured 9.4 with openvibe-shared 4.161.0, plus room for 4.162.0–4.163.0, 2026-11-09
    externalFiles: 0,   // 0
};

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

(async () => {
    // A database of its own (not the shared dev PGlite in data/pglite, and not whatever the caller's
    // DATABASE_URL names), so the measurement is the server on a fresh database and the run leaves nothing.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-budget-'));
    const pgliteDir = path.join(dir, 'pglite');
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test',
            DATABASE_URL: '', DATABASE_DIRECT_URL: '', VALKEY_URL: '', HELP_PGLITE_DIR: pgliteDir,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    const base = `http://127.0.0.1:${port}`;
    try {
        let up = false;
        for (let i = 0; i < 600 && !up; i++) {
            up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
            if (!up) await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(up, `the server did not start:\n${stderr}`);
        assert.ok(fs.existsSync(pgliteDir), 'the server did not use the isolated database (HELP_PGLITE_DIR)');
        const m = await measure({ base });
        const over = check(m, BUDGETS);
        assert.deepStrictEqual(over, [], format(m, over));
        console.log(format(m));
        console.log('perf budget: all checks passed');
    } finally {
        child.kill();
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch((err) => { console.error(err); process.exitCode = 1; });
