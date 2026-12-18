'use strict';
// IndexNow for OpenVibe.Help (plan-seo-agents-1216, 12-17): a configured key is served at /<key>.txt,
// the public page list feeds the boot ping with absolute URLs on the site's host, and pings carry the
// protocol body. Without a key nothing is served or sent.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { publicPages, indexNowUrls } = require('../server/http/discovery');

(async () => {
    await check('no key: IndexNow is disabled and no key file is served', async () => {
        const t = await boot();
        try {
            assert.strictEqual(t.ctx.indexnow.enabled, false);
            const r = await t.get('/abcdef123456.txt');
            assert.strictEqual(r.status, 404, 'no key file route when disabled');
        } finally { await t.close(); }
    });

    await check('malformed key: Help still boots, IndexNow is disabled, and the log omits the key', async () => {
        const bad = 'not a real key!';
        const t = await boot({ env: { INDEXNOW_KEY: bad } });
        try {
            assert.strictEqual(t.ctx.indexnow.enabled, false);
            assert.strictEqual((await t.get('/api/health')).status, 200, 'the app booted and serves');
            assert.ok(/IndexNow disabled: INDEXNOW_KEY is malformed/.test(t.logs()), 'the reason is logged');
            assert.ok(!t.logs().includes(bad), 'the malformed key value is never logged');
            const r = await t.get(`/${encodeURIComponent(bad)}.txt`);
            assert.notStrictEqual(r.status, 200, 'no malformed key file is served');
        } finally { await t.close(); }
    });

    await check('configured key is served and pings carry the IndexNow protocol body', async () => {
        const sent = [];
        const fetchImpl = async (url, opts) => {
            sent.push({ url, method: opts.method, headers: opts.headers, body: JSON.parse(opts.body) });
            return { status: 200, headers: { get: () => null } };
        };
        const t = await boot({ env: { INDEXNOW_KEY: 'helpkey12345' }, indexNowFetch: fetchImpl, indexNowForce: true });
        try {
            assert.strictEqual(t.ctx.indexnow.enabled, true);
            const key = await t.get('/helpkey12345.txt');
            assert.strictEqual(key.status, 200);
            assert.match(key.headers.get('content-type') || '', /^text\/plain/);
            assert.strictEqual(key.headers.get('cache-control'), 'public, max-age=3600');
            assert.strictEqual(key.text, 'helpkey12345');
            assert.strictEqual((await t.get('/wrongkey12345.txt')).status, 404);

            const urls = indexNowUrls(t.config, t.ctx.catalog);
            assert.strictEqual(urls.length, publicPages(t.ctx.catalog).length, 'one URL per public page');
            assert.ok(urls.includes('https://openvibe.help/') && urls.includes('https://openvibe.help/sites'), 'home and sites');
            assert.ok(urls.some((u) => u.startsWith('https://openvibe.help/a/')), 'answers are included');
            for (const privatePath of ['/tickets', '/staff', '/auth/', '/api/']) {
                assert.ok(!urls.some((u) => u.startsWith(`https://openvibe.help${privatePath}`)), `${privatePath} is never pinged`);
            }

            const sample = urls.slice(0, 3);
            const r = await t.ctx.indexnow.ping(sample);
            assert.strictEqual(r.sent, sample.length, 'the ping was accepted');
            assert.strictEqual(sent.length, 1);
            assert.strictEqual(sent[0].url, 'https://api.indexnow.org/indexnow');
            assert.strictEqual(sent[0].method, 'POST');
            assert.deepStrictEqual(sent[0].body.host, 'openvibe.help');
            assert.deepStrictEqual(sent[0].body.key, 'helpkey12345');
            assert.deepStrictEqual(sent[0].body.keyLocation, 'https://openvibe.help/helpkey12345.txt');
            assert.deepStrictEqual(sent[0].body.urlList, sample);

            const queued = t.ctx.indexnow.pingSoon([urls[3]]);
            assert.strictEqual(queued, 1, 'pingSoon queued one URL');
            await t.ctx.indexnow.flush();
            assert.strictEqual(sent.length, 2, 'flush sent the queued ping');
            assert.deepStrictEqual(sent[1].body.urlList, [urls[3]]);
        } finally { await t.close(); }
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
