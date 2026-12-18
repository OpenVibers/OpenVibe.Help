'use strict';
// /citation-needed: every claim and direct answer carries the relevant pinned evidence on both forges.
const assert = require('node:assert/strict');
const a = require('../server/http/answers');
const { boot } = require('./helpers/boot');

const proof = [
    ['README.md', 'docs/worker.md', 'migrations/0037_shared_desktops_jobs.sql', 'docs/ai.md'],
    ['docs/access-and-agents.md', 'docs/computer.md', 'internal/agent/access.go'],
    ['public/js/my/machines.js', 'internal/worker/egress_linux.go', 'migrations/0104_link_egress_opt_in.sql'],
    ['server/db/database.js', 'public/js/chat.js', 'server/streaming/broadcast-server.js', 'server/social/network-follows.js'],
    ['server/ai/viewers/routes.js', 'server/ai/viewers/roster.js'],
    ['public/fragments/dashboard.html', 'server/ai/byo-credentials.js', 'server/ai/context/index.js'],
    ['SECURITY_AUDIT.md'],
    ['SECURITY_AUDIT.md', 'server/media-client.js', 'server/auth.js', 'public/js/app.js', 'public/js/stream-player.js', 'server/web/assets.js'],
    ['openvibe-sw.js', 'apps/client/src/render/sceneSetup.ts'],
    ['.github/workflows/release.yml', 'install/install.sh', 'scripts/dist.sh'],
    ['docs/connect.md', 'server/shares.js', 'server/edge/proxy.js', 'server/edge/inspector.js', 'README.md'],
];
function assertSources(cites, markup) {
    assert.ok(cites.length, 'every answer has at least one citation');
    for (const { repo, sha, path, start, end } of cites) {
        assert.match(repo, /^OpenVibe\.[A-Za-z]+$/);
        assert.match(sha, /^[0-9a-f]{40}$/);
        assert.match(path, /^[\w./-]+$/);
        assert.ok(!path.startsWith('/') && !path.split('/').includes('..'));
        assert.ok(Number.isInteger(start) && start > 0 && Number.isInteger(end) && end >= start);
        const github = `https://github.com/OpenVibers/${repo}/blob/${sha}/${path}#L${start}${start === end ? '' : `-L${end}`}`;
        const forge = `https://git.openvibe.codes/openvibers/${repo.toLowerCase()}/blob?ref=${sha}&amp;path=${encodeURIComponent(path)}#L${start}`;
        assert.ok(markup.includes(`href="${github}"`), github);
        assert.ok(markup.includes(`href="${forge}"`), forge);
    }
}

(async () => {
    const t = await boot({ network: { publicSettings: { help_answers_alias: ' /Public-Answers ' } } });
    try {
        assert.strictEqual(a.PATH, '/citation-needed');
        const page = await t.get(a.PATH);
        assert.strictEqual(page.status, 200);
        const alias = await t.get('/public-answers');
        assert.strictEqual(alias.status, 302);
        assert.strictEqual(alias.headers.get('location'), a.PATH);
        assert.strictEqual(alias.headers.get('cache-control'), 'no-store');
        assert.strictEqual((await t.get('/docs')).status, 200, 'owned Help routes still work');
        assert.match(page.headers.get('content-type') || '', /^text\/html/);
        const html = page.text;
        const cards = html.split('<ol class="cn-claims">')[1].split('</ol>')[0].split(/<li class="cn-claim /).slice(1);
        assert.strictEqual(cards.length, 11, 'exactly eleven separately sourced claims');
        assert.strictEqual((html.match(/class="cn-stamp /g) || []).length, 11, 'each claim has a visible stamped finding');
        a.CLAIMS.forEach((claim, i) => {
            assert.ok(a.VERDICT[claim.verdict]);
            for (const path of proof[i]) assert.ok(claim.cites.some((cite) => cite.path === path), `claim ${i + 1} needs ${path}`);
            assertSources(claim.cites, cards[i]);
        });
        const questions = html.split('id="cn-qs-h"')[1].split('</dl>')[0].split('<div class="cn-q">').slice(1);
        assert.strictEqual(questions.length, 5, 'all direct questions including Connect');
        a.QUESTIONS.forEach(([, , cites], i) => assertSources(cites, questions[i]));
        assert.ok(a.CLAIMS[6].cites.some((c) => c.path === 'SECURITY_AUDIT.md' && c.start <= 17 && c.end < 76),
            'claim 7 cites the remediations table, not only the remaining risks');
        assert.ok(a.CLAIMS[7].cites.some((c) => c.path === 'SECURITY_AUDIT.md' && c.start === 88 && c.end >= 106),
            'claim 8 cites the open rows and hardening steps separately');
        assert.match(cards[2], /off if there is no saved choice and preserves all recorded choices/);
        assert.match(cards[4], /Unresolved relay handles would not receive a notice/);
        assert.match(cards[7], /report-only, not enforced/);
        assert.match(cards[8], /not an inspection of every dependency/);
        assert.match(cards[9], /not an independent publisher signature/);
        assert.match(cards[10], /whole selected HTTP app/);
        assert.doesNotMatch(html, /cn-score|same as|no source given|lines of code the report cited|every finding.*fixed|no site has a path|not a risk|the moment you revoke|not one line of code|2gpsupreme|idiot|moron/i);
    } finally { await t.close(); }

    const res = (body, ok = true) => ({ ok, json: async () => body });
    const settings = (help_answers_alias) => res({ settings: { help_answers_alias } });
    let time = 0;
    const now = () => time;
    const src = (reply) => a.aliasSource({ networkUrl: 'https://network.test', fetchImpl: async () => reply, now });
    assert.strictEqual(await src(settings(' /My-Link ')).read(), 'my-link', 'optional slash, trim and ASCII case');
    for (const invalid of [null, 123, {}, ' ', '..', '../admin', '//elsewhere', 'end/', 'a?b', 'a#b', '%61', 'K', 'é', 'ab cd', 'x'.repeat(81)]) {
        assert.strictEqual(await src(settings(invalid)).read(), '', `invalid alias ${String(invalid)}`);
    }
    for (const reserved of ['tickets', 'citation-needed', 'a', 'internal', 'docs', 'terms', 'privacy', 'dmca', 'refunds', 'contact', 'how-it-works', 'stats']) {
        assert.strictEqual(await src(settings('/' + reserved.toUpperCase())).read(), '', `preserve /${reserved}`);
    }
    assert.strictEqual(await src(res({}, false)).read(), '', 'no answer from Network means no alias');
    let calls = 0, reply = settings('short');
    const cached = a.aliasSource({ networkUrl: 'https://network.test/', now, maxAgeMs: 50, retryAgeMs: 10, fetchImpl: (url) => {
        calls++;
        assert.strictEqual(url, 'https://network.test/api/v1/settings/public');
        if (reply instanceof Error) throw reply;
        return Promise.resolve(reply);
    } });
    assert.deepStrictEqual(await Promise.all([cached.read(), cached.read()]), ['short', 'short']);
    assert.strictEqual(calls, 1, 'concurrent callers share one refresh');
    time = 50; reply = new Error('Network offline');
    assert.strictEqual(cached.peek(), '', 'expired aliases are not served from peek');
    assert.strictEqual(await cached.read(), '', 'outage cannot extend a stale redirect');
    time = 59;
    assert.strictEqual(await cached.read(), '');
    assert.strictEqual(calls, 2, 'failure has a short retry window');
    time = 60; reply = settings('/New-Link');
    assert.strictEqual(await cached.read(), 'new-link', 'can recover after a synchronous fetch error');
    time = 110; reply = settings(null);
    assert.strictEqual(await cached.read(), '', 'an authoritative clear forgets the old setting');
    time = 120; reply = settings('not-yet');
    assert.strictEqual(await cached.read(), '', 'a clear uses the normal successful cache duration');
    assert.strictEqual(calls, 4);
    console.log('answers-page: public route, per-claim and per-question sources, and safe alias refresh passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
