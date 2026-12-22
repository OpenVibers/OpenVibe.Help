'use strict';
/**
 * One source of truth for what a site is (SEARCH-04): the line a person reads on the site list, the line the API's
 * `what` and llms.txt give an agent, and the site's own page and its Markdown twin all say the same words. A site the
 * catalog leaves out on purpose (an operational host) is absent the same way everywhere: no list entry, no page, no
 * twin, an API 404, nothing in llms.txt or the sitemap.
 */
const assert = require('assert');
const { esc } = require('../server/render/html');
const { boot, check, done } = require('./helpers/boot');

const CURRENT = 'openvibe.live';
const ABSENT = 'admin.openvibe.network';

/** The visible page: after the head, without scripts, so a meta description or JSON-LD cannot stand in for it. */
const body = (htmlText) => htmlText.slice(htmlText.indexOf('</head>')).replace(/<script[\s\S]*?<\/script>/g, '');

(async () => {
    const t = await boot();
    const catalog = t.ctx.catalog;
    const site = catalog.get(CURRENT);

    await check(`${CURRENT} says the same one line on the list, its page, its twin, the API and llms.txt`, async () => {
        assert.ok(site && site.live && site.oneLine, `${CURRENT} is a live site with a one line`);
        const list = await t.get('/sites');
        assert.strictEqual(list.status, 200);
        assert.ok(body(list.text).includes(`href="/sites/${CURRENT}"`), 'the site list links the page');
        assert.ok(body(list.text).includes(esc(site.oneLine)), 'the site list shows the line');

        const page = await t.get(`/sites/${CURRENT}`);
        assert.strictEqual(page.status, 200);
        assert.ok(body(page.text).includes(esc(site.oneLine)), 'the site page shows the line the list showed');
        assert.match(body(page.text), />live</, 'the page names the state');

        const twin = await t.get(`/sites/${CURRENT}.md`);
        assert.strictEqual(twin.status, 200);
        assert.match(twin.headers.get('content-type') || '', /^text\/markdown/);
        assert.ok(twin.text.includes(site.oneLine), 'the Markdown twin carries the same line');

        const api = await t.get(`/api/v1/sites/${CURRENT}`);
        assert.strictEqual(api.status, 200);
        assert.strictEqual(api.json().what, site.oneLine);
        assert.strictEqual(api.json().state, 'live');

        const llms = await t.get('/llms.txt');
        assert.ok(llms.text.includes(`live — ${site.oneLine}`), 'llms.txt gives the same line and state');
    });

    await check('every site page shows the line its list card shows', async () => {
        const missing = [];
        for (const s of catalog.sites) {
            const page = await t.get(`/sites/${s.id}`);
            if (page.status !== 200 || !body(page.text).includes(esc(s.oneLine))) missing.push(s.id);
        }
        assert.deepStrictEqual(missing, [], `pages without their own line: ${missing.join(', ')}`);
    });

    await check(`${ABSENT} is left out the same way everywhere`, async () => {
        assert.strictEqual(catalog.get(ABSENT), null, 'an operational host is not a site');
        const list = await t.get('/sites');
        assert.ok(!list.text.includes(`/sites/${ABSENT}`), 'not on the site list');
        assert.strictEqual((await t.get(`/sites/${ABSENT}`)).status, 404);
        assert.strictEqual((await t.get(`/sites/${ABSENT}.md`)).status, 404);
        const api = await t.get(`/api/v1/sites/${ABSENT}`);
        assert.strictEqual(api.status, 404);
        assert.match(api.text, /help\.site\.not_found/);
        assert.ok(!(await t.get('/llms.txt')).text.includes(`/sites/${ABSENT}`), 'not in llms.txt');
        assert.ok(!(await t.get('/sitemap.xml')).text.includes(`/sites/${ABSENT}`), 'not in the sitemap');
    });

    await t.close();
    done();
})();
