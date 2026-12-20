'use strict';
// Help consumer (plan-link-graph-1218, piece 5): a public answer page links our registry terms inside the
// manifest answer and carries the mentions as DefinedTerm JSON-LD. The registry matcher is cached, a failed
// refresh keeps the last good matcher, and the first failure leaves the page plain.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { createTermsLinker } = require('../server/terms-linker');

(async () => {
    const terms = [
        { id: 'connect', label: 'OpenVibe Connect', aliases: ['Connect'], url: 'https://connect.openvibe.link/', summary: 'Your computer, on the web', site: 'connect' },
        { id: 'site:live', label: 'OpenVibe.Live', aliases: ['OpenVibe Live'], url: 'https://openvibe.live/', summary: 'Go live from your browser', site: 'live', kind: 'site', sameAs: 'https://example.test/live' },
    ];
    let calls = 0, clock = 1000, fail = false;
    const fake = createTermsLinker({
        config: { networkUrl: 'http://terms.test' }, now: () => clock,
        fetchImpl: async () => {
            calls++;
            if (fail) throw new Error('registry down');
            return { ok: true, status: 200, json: async () => ({ version: 'v1', terms }) };
        },
    });
    await check('the registry matcher is fetched once per TTL and respects the linker skips', async () => {
        const m = await fake.matcher();
        assert.ok(m);
        const out = fake.linkHtml('<p>We use Connect here.</p><blockquote>Connect stays quoted</blockquote><code>Connect</code><a href="/x">Connect</a><h2>Connect</h2>', { matcher: m });
        assert.match(out.html, /class="ov-term" href="https:\/\/connect\.openvibe\.link\/"/);
        assert.deepStrictEqual(out.mentions.map((x) => x.id), ['connect']);
        assert.ok(out.html.includes('<blockquote>Connect stays quoted</blockquote>'));
        assert.ok(out.html.includes('<code>Connect</code>'));
        assert.ok(out.html.includes('<a href="/x">Connect</a>'));
        assert.ok(out.html.includes('<h2>Connect</h2>'));
        await fake.matcher();
        assert.strictEqual(calls, 1, 'second read inside the TTL is cached');
        clock += 10 * 60_000;
        fail = true;
        assert.ok(await fake.matcher(), 'a failed refresh keeps the last good matcher');
        assert.strictEqual(calls, 2);
        const missing = createTermsLinker({ config: { networkUrl: 'http://terms.test' }, now: () => 1000, fetchImpl: async () => ({ ok: false, status: 503 }) });
        assert.strictEqual(await missing.matcher(), null, 'a missing first answer is null');
        assert.deepStrictEqual(missing.linkHtml('<p>Connect</p>', { matcher: null }), { html: '<p>Connect</p>', mentions: [] });
    });

    const t = await boot();
    try {
        await check('an answer page links a known term and carries DefinedTerm mentions in its JSON-LD', async () => {
            t.network.setTerms({ version: 'test-terms-1', terms });
            const article = t.ctx.catalog.articles.find((a) => a.answer.includes('OpenVibe.Live'));
            assert.ok(article, 'the catalog fixture has an answer mentioning OpenVibe.Live');
            const r = await t.get(article.path);
            assert.strictEqual(r.status, 200, article.path);
            assert.match(r.text, /<a class="ov-term" href="https:\/\/openvibe\.live\/"[^>]*>OpenVibe\.Live<\/a>/, 'the answer links the known term');
            const blocks = [...r.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
            assert.strictEqual(blocks.length, 1, 'one JSON-LD script');
            const nodes = blocks[0]['@graph'] || [blocks[0]];
            const articleNode = nodes.find((n) => n['@type'] === 'Article');
            assert.ok(articleNode && Array.isArray(articleNode.mentions) && articleNode.mentions.some((m) => m['@type'] === 'DefinedTerm' && m.name === 'OpenVibe.Live' && m.url === 'https://openvibe.live/' && m.sameAs === 'https://example.test/live'));
        });
        await check('a failed registry read leaves the answer plain', async () => {
            const fresh = await boot();
            try {
                fresh.network.setDown(true);
                const article = fresh.ctx.catalog.articles.find((a) => a.answer.includes('OpenVibe.Live'));
                const r = await fresh.get(article.path);
                assert.strictEqual(r.status, 200);
                assert.ok(!r.text.includes('class="ov-term"'));
                assert.ok(r.text.includes('OpenVibe.Live'));
            } finally { await fresh.close(); }
        });
    } finally { await t.close(); }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
