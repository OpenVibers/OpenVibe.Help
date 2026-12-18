'use strict';
// The answer page (/citation-needed, 12-17): every claim answered, every source pinned to a commit and a line on both
// forges, and the admin's second address (Network's help_answers_alias) read safely.
const assert = require('assert');
const a = require('../server/http/answers');

(async () => {
    const html = String(a.body());
    assert.strictEqual(a.PATH, '/citation-needed');
    assert.strictEqual((html.match(/class="cn-claim /g) || []).length, a.CLAIMS.length, 'every claim is drawn');
    a.CLAIMS.forEach((c) => assert.ok(a.VERDICT[c.verdict], `a known verdict: ${c.verdict}`));
    const gh = html.match(/https:\/\/github\.com\/OpenVibers\/[^"]+/g) || [];
    const cited = gh.filter((u) => /\/blob\/[0-9a-f]{40}\//.test(u));
    assert.ok(cited.length >= 10, 'sources are pinned to commits');
    cited.forEach((u) => assert.match(u, /#L\d+(-L\d+)?$/, `a pinned source names its lines: ${u}`));
    const forge = html.match(/https:\/\/git\.openvibe\.codes\/openvibers\/[^"]+/g) || [];
    assert.strictEqual(forge.length, cited.length, 'each source is on OpenVibe Git too');
    forge.forEach((u) => assert.match(u, /blob\?ref=[0-9a-f]{40}&amp;path=[^#]+#L\d+$/, `forge link: ${u}`));
    assert.match(html, /<b>0<\/b><span>lines of code the report cited<\/span>/, 'the report cited nothing');
    assert.ok(!/2gpsupreme|idiot|moron/i.test(html), 'the page answers claims, not a person');

    const res = (body, ok = true) => async () => ({ ok, json: async () => body });
    let t = 0; const now = () => t;
    const src = (body, ok) => a.aliasSource({ networkUrl: 'https://network.test', fetchImpl: res(body, ok), now });
    assert.strictEqual(await src({ settings: { help_answers_alias: '/My-Link' } }).read(), 'my-link', 'an alias is one lowercase segment');
    assert.strictEqual(await src({ settings: { help_answers_alias: 'tickets' } }).read(), '', 'never one of Help\'s own pages');
    assert.strictEqual(await src({ settings: { help_answers_alias: 'citation-needed' } }).read(), '', 'never the page itself');
    assert.strictEqual(await src({ settings: { help_answers_alias: '../admin' } }).read(), '', 'never an unsafe path');
    assert.strictEqual(await src({}, false).read(), '', 'no answer from Network: no alias');
    let calls = 0;
    const cached = a.aliasSource({ networkUrl: 'https://network.test', now, fetchImpl: async () => { calls += 1; return { ok: true, json: async () => ({ settings: { help_answers_alias: 'short' } }) }; } });
    await cached.read(); await cached.read();
    assert.strictEqual(calls, 1, 'read once, then kept');
    t = 400_000; await cached.read();
    assert.strictEqual(calls, 2, 'read again after a few minutes');
    console.log('answers-page: claims drawn, sources pinned on both forges, alias safe and cached');
})().catch((e) => { console.error(e); process.exit(1); });
