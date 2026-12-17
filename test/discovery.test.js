'use strict';
/**
 * The public crawl artifacts (plan T11), fetched from the booted app: /robots.txt, /sitemap.xml,
 * /llms.txt, /llms-full.txt and the home page's JSON-LD. Each is served with the right status and
 * content type, carries at least one real entry, lists public pages only, and takes lastmod from the
 * site's own data (STATUS.json) — never from the clock.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { boot, check, done } = require('./helpers/boot');

const jq = (selector, body) => JSON.parse(execFileSync('jq', ['-c', selector], { input: body, encoding: 'utf8' }).trim());

const STATUS_UPDATED = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'STATUS.json'), 'utf8')).updated;
// llms.txt names the public machine endpoints on purpose, so only sign-in and the API are private there.
const PRIVATE = ['/auth/', '/api/'];

(async () => {
    const t = await boot();
    try {
        await check('robots.txt: 200 text/plain, sign-in and the API disallowed, the public pages crawlable, sitemap named', async () => {
            const r = await t.get('/robots.txt');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^text\/plain/);
            assert.match(r.headers.get('cache-control') || '', /public, max-age=\d+/);
            for (const d of ['/auth/', '/api/']) assert.ok(r.text.includes(`Disallow: ${d}`), `missing Disallow: ${d}`);
            for (const d of ['/updates']) assert.ok(!r.text.includes(`Disallow: ${d}`), `${d} must stay crawlable`);
            assert.ok(r.text.includes('Sitemap: https://openvibe.help/sitemap.xml'), 'sitemap not named');
            assert.ok(/^User-agent: \*$/m.test(r.text), 'no User-agent: * group');
        });

        await check('sitemap.xml: 200 application/xml, real entries, lastmod from the data', async () => {
            const r = await t.get('/sitemap.xml');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^application\/xml/);
            assert.match(r.headers.get('cache-control') || '', /public, max-age=\d+/);
            for (const p of ['/', '/updates']) assert.ok(r.text.includes(`<loc>https://openvibe.help${p}</loc>`), `no ${p} entry`);
            for (const p of ['/auth/login', '/api/v1/ping']) assert.ok(!r.text.includes(`<loc>https://openvibe.help${p}</loc>`), `${p} is not a public page`);
            const lastmods = [...r.text.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) => m[1]);
            assert.ok(lastmods.length > 0, 'no lastmod anywhere');
            assert.ok(lastmods.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)), `bad lastmod: ${lastmods.slice(0, 3)}`);
            assert.ok(lastmods.every((d) => d === STATUS_UPDATED), `lastmod must come from STATUS.json (${STATUS_UPDATED}), got ${[...new Set(lastmods)].join(', ')}`);
            for (const p of PRIVATE) assert.ok(!r.text.includes(`https://openvibe.help${p}`), `private path in sitemap: ${p}`);
        });

        await check('llms.txt: 200 text/plain, real links, command line and agent links, nothing private', async () => {
            const r = await t.get('/llms.txt');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^text\/plain/);
            assert.match(r.headers.get('cache-control') || '', /public, max-age=\d+/);
            assert.ok(r.text.startsWith('# OpenVibe.Help'), 'no title');
            // AGT-5: each of Help's own pages is linked at its Markdown twin, and the secondary links are Optional.
            assert.ok(r.text.includes('(https://openvibe.help/index.md)'), 'the home link is not its twin');
            assert.ok(r.text.includes('(https://openvibe.help/updates.md)'), 'no updates link');
            assert.ok(r.text.includes('\n## Optional\n'), 'no ## Optional section');
            assert.ok(r.text.includes('(https://openvibe.services)'), 'no pointer to the developer platform');
            assert.ok(r.text.includes('https://openvibe.help/sitemap.xml'), 'sitemap not listed');
            assert.ok(r.text.includes('(https://openvibe.help/llms-full.txt)'), 'llms-full.txt not listed');
            assert.strictEqual((r.text.match(/## Command line/g) || []).length, 1, 'one Command line section');
            assert.ok(r.text.includes('curl -fsS "https://openvibe.help/api/v1/sites" | jq \'.count\''), 'sites recipe');
            assert.ok(r.text.includes('curl -fsS "https://openvibe.help/api/v1/sites/openvibe.live" | jq'), 'site recipe');
            assert.ok(r.text.includes('curl -fsS "https://openvibe.help/api/v1/articles?q=live" | jq'), 'articles recipe');
            assert.ok(r.text.includes('-H "Accept: text/markdown" "https://openvibe.help/docs"'), 'Markdown docs recipe');
            assert.ok(r.text.includes('https://openvibe.help/.well-known/agent.json'), 'agent descriptor linked');
            assert.ok(r.text.includes('https://openvibe.help/.well-known/mcp.json'), 'MCP card linked');
            assert.ok(r.text.includes('https://openvibe.help/openapi.json'), 'OpenAPI linked');
            assert.ok(r.text.includes('https://openvibe.network/agents'), 'network agent front door linked');
            for (const p of ['/auth/']) assert.ok(!r.text.includes(`https://openvibe.help${p}`), `private path in llms.txt: ${p}`);
        });

        await check('documented CLI recipes run on Help fixtures and /docs answers Markdown', async () => {
            const sitesRes = await t.get('/api/v1/sites');
            assert.strictEqual(sitesRes.status, 200);
            const sitesBody = sitesRes.json();
            assert.strictEqual(jq('.count', sitesRes.text), sitesBody.sites.length, 'sites recipe count matches the fixture');
            assert.ok(sitesBody.sites.length > 0);

            const siteRes = await t.get('/api/v1/sites/openvibe.live');
            assert.strictEqual(siteRes.status, 200);
            const siteBody = siteRes.json();
            assert.deepStrictEqual(jq('{name, state, questions: (.faq | length)}', siteRes.text), {
                name: siteBody.name, state: siteBody.state, questions: siteBody.faq.length,
            }, 'site recipe selector extracts real fixture values');

            const articlesRes = await t.get('/api/v1/articles?q=live');
            assert.strictEqual(articlesRes.status, 200);
            const articlesBody = articlesRes.json();
            const first = jq('.articles[0] | {question, url}', articlesRes.text);
            assert.strictEqual(first.question, articlesBody.articles[0].question);
            assert.strictEqual(first.url, articlesBody.articles[0].url);
            assert.ok(first.question && first.url);

            const docs = await t.get('/docs', { headers: { accept: 'text/markdown' } });
            assert.strictEqual(docs.status, 200);
            assert.match(docs.headers.get('content-type') || '', /^text\/markdown/);
            assert.match(docs.text, /API guide/);
        });

        await check('llms-full.txt: 200 text/plain, the site title, and every page the sitemap lists', async () => {
            const r = await t.get('/llms-full.txt');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^text\/plain/);
            assert.match(r.headers.get('cache-control') || '', /public, max-age=\d+/);
            assert.ok(r.text.startsWith('# OpenVibe.Help'), 'no title');
            const sitemap = await t.get('/sitemap.xml');
            const locs = [...sitemap.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
            assert.ok(locs.length >= 2, `sitemap too small: ${locs.length}`);
            for (const loc of locs) assert.ok(r.text.includes(loc), `llms-full.txt is missing ${loc}`);
            assert.ok(r.text.includes('URL: https://openvibe.help/updates\n'), 'no /updates entry');
            assert.ok(r.text.includes('Command line') && r.text.includes('curl -fsS "https://openvibe.help/api/v1/sites" | jq'), 'llms-full has the command-line recipes');
            for (const p of ['/auth/', '/tickets', '/staff']) assert.ok(!r.text.includes(`https://openvibe.help${p}`), `private path in llms-full.txt: ${p}`);
            assert.ok(!r.text.includes('/api/v1/tickets'), 'private tickets API stays out of llms-full');
        });

        await check('agent discovery links real docs and OpenAPI, with public reads and private tickets', async () => {
            const discovery = await t.get('/.well-known/agent.json');
            assert.strictEqual(discovery.status, 200);
            const manifest = JSON.parse(discovery.text);
            assert.strictEqual(manifest.docs, 'https://openvibe.help/docs');
            assert.strictEqual(manifest.openapi, 'https://openvibe.help/openapi.json');
            assert.ok(!('mcp' in manifest));
            const docs = await t.get('/docs');
            assert.strictEqual(docs.status, 200);
            assert.match(docs.headers.get('content-type'), /^text\/html/);
            assert.match(docs.text, /API guide[\s\S]*href="\/openapi\.json"/);
            const twin = await t.get('/docs.md');
            assert.strictEqual(twin.status, 200);
            assert.match(twin.headers.get('content-type'), /^text\/markdown/);
            assert.match(twin.text, /API guide/);
            const doc = JSON.parse((await t.get('/openapi.json')).text);
            assert.strictEqual(doc.externalDocs.url, manifest.docs);
            assert.ok(doc.paths['/api/v1/sites'].get);
            assert.ok(doc.paths['/api/v1/articles'].get);
            assert.strictEqual((await t.get('/api/v1/sites')).status, 200);
            assert.strictEqual((await t.get('/api/v1/articles?q=live')).status, 200);
            assert.strictEqual((await t.get('/api/v1/tickets')).status, 401);
        });

        await check('home page: WebSite + the site\'s primary type, the same for every crawler', async () => {
            const r = await t.get('/');
            assert.strictEqual(r.status, 200);
            const blocks = [...r.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
            const types = blocks.map((b) => b['@type']);
            assert.ok(types.includes('WebSite'), `no WebSite node: ${types}`);
            assert.ok(types.includes('WebApplication'), `no primary-type node: ${types}`);
            const site = blocks.find((b) => b['@type'] === 'WebSite');
            assert.strictEqual(site.url, 'https://openvibe.help');
            assert.strictEqual(site.name, 'OpenVibe.Help');
            const page = blocks.find((b) => b['@type'] === 'WebPage');
            assert.strictEqual(page.url, 'https://openvibe.help/');
        });
    } finally { await t.close(); }
    done();
})();
