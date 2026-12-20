'use strict';
/**
 * Searched discovery copy (M6-1), pinned on the served bytes: the llms.txt summary and Start here note lead
 * with what people search for (help centre, search the answers, support ticket), the Elsewhere section links
 * Community descriptively, and llms-full.txt titles name the searched page (answers for every site; one
 * site's help) instead of bare labels. Boot-free: the discovery router is mounted on a fake catalog.
 * The HTML page titles themselves live in pages.js/layout.js (held by Help #486/#489) — follow-up there.
 */
delete process.env.NODE_USE_ENV_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';
const assert = require('assert');
const http = require('http');
const express = require('express');
const { createDiscoveryRoutes } = require('../server/http/discovery');

const catalog = {
    sites: [
        { id: 'openvibe.games', name: 'OpenVibe.Games', live: true, state: 'live', oneLine: 'free browser games', description: 'Play free games in your browser.' },
        { id: 'openvibe.network', name: 'OpenVibe.Network', live: true, state: 'live', oneLine: 'one account for every site', description: '' },
    ],
    articles: [
        { path: '/a/openvibe.games/how-do-i-save-my-game', question: 'How do I save my game?', answer: 'Games save to your account automatically.', siteName: 'OpenVibe.Games' },
    ],
};

function get(server, path) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: server.address().port, path, agent: false }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (d) => { body += d; });
            res.on('end', () => resolve({ status: res.statusCode, body }));
        }).on('error', reject);
    });
}

(async () => {
    const app = express();
    app.use(createDiscoveryRoutes({ config: { baseUrl: 'https://openvibe.help' }, catalog }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
        const llms = await get(server, '/llms.txt');
        assert.strictEqual(llms.status, 200);
        assert.ok(llms.body.includes('> OpenVibe.Help: the help centre for every OpenVibe site. Search the answers each site publishes about itself, browse them site by site, or open a support ticket — every answer links back to the site it came from.'), 'llms summary leads with the searched words');
        assert.ok(llms.body.includes('- [OpenVibe.Help](https://openvibe.help/index.md): search the answers for every site, browse the sites one by one, open a support ticket'), 'Start here first link carries the searched note');
        assert.ok(llms.body.includes('- [OpenVibe.Community](https://openvibe.community): community forums and discussion for every site'), 'Elsewhere links Community descriptively');
        assert.ok(llms.body.includes('- [Every OpenVibe site](https://openvibe.help/sites.md): 2 sites with their state and their own words'), 'Start here sites link unchanged and exact');

        const full = await get(server, '/llms-full.txt');
        assert.strictEqual(full.status, 200);
        assert.ok(full.body.includes('OpenVibe.Help: answers for every OpenVibe site'), 'llms-full home title is searched');
        assert.ok(full.body.includes('OpenVibe.Games help: questions and answers'), 'llms-full per-site title names the site help');
        assert.ok(full.body.includes('How do I save my game?'), 'article questions stay verbatim');
        console.log('seo-discovery: ok');
    } finally { server.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
