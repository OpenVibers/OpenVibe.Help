'use strict';
/**
 * Searched discovery copy (M6-1), pinned on the served bytes from the REAL catalog (the contracts
 * manifests, via createCatalog — no fabricated sites): the llms.txt summary and Start here note lead with
 * what people search for (help centre, search the answers, support ticket), the Elsewhere section links
 * Community descriptively, and llms-full.txt promises "questions and answers" only for sites that actually
 * have FAQs here — the site pages themselves say "No questions yet" for the rest, so their titles carry no
 * FAQ claim. Boot-free: the discovery router is mounted on the real catalog.
 * The HTML page titles themselves live in pages.js/layout.js (held by Help #486/#489) — follow-up there.
 */
delete process.env.NODE_USE_ENV_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';
const assert = require('assert');
const http = require('http');
const express = require('express');
const { createDiscoveryRoutes } = require('../server/http/discovery');
const { createCatalog } = require('../server/catalog');

const catalog = createCatalog();
const faqCount = (s) => (((catalog.bySite && catalog.bySite.get(s.domain)) || []).length);
const populated = catalog.sites.find((s) => faqCount(s) > 0);
const noFaq = catalog.sites.find((s) => faqCount(s) === 0);
assert.ok(populated, 'real catalog has a site with FAQs');
assert.ok(noFaq, 'real catalog has a site without FAQs');
const withFaqs = catalog.sites.filter((s) => faqCount(s) > 0).length;
assert.ok(withFaqs > 0 && withFaqs < catalog.sites.length, `answers coverage is a proper subset (${withFaqs}/${catalog.sites.length})`);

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
        assert.ok(llms.body.includes('- [OpenVibe.Help](https://openvibe.help/index.md): search the published answers, browse every site one by one, open a support ticket'), 'Start here first link distinguishes published answers from directory coverage');
        assert.ok(!llms.body.includes('search the answers for every site'), 'Start here no longer promises answers for every site');
        assert.ok(llms.body.includes('- [OpenVibe.Community](https://openvibe.community): community forums and discussion for every site'), 'Elsewhere links Community descriptively');
        assert.ok(llms.body.includes(`- [Every OpenVibe site](https://openvibe.help/sites.md): ${catalog.sites.length} sites with their state; ${withFaqs} of them publish answers here`), 'Start here sites link distinguishes directory coverage from answers coverage');

        const full = await get(server, '/llms-full.txt');
        assert.strictEqual(full.status, 200);
        // Index cases.
        assert.ok(full.body.includes('OpenVibe.Help: help pages for every OpenVibe site'), 'llms-full home title promises help pages (directory coverage), not answers');
        assert.ok(!full.body.includes('answers for every OpenVibe site'), 'llms-full no longer promises answers for every site');
        assert.ok(full.body.includes(`${withFaqs} of them publish questions and answers here`), 'llms-full sites text states the real answers coverage');
        assert.ok(full.body.includes('Every OpenVibe site explained'), 'llms-full sites index title is searched');
        // Populated case: the real site name plus the FAQ promise its page keeps.
        assert.ok(full.body.includes(`${populated.name} help: questions and answers`), `populated site (${populated.name}) title carries the FAQ wording`);
        // No-FAQ case: actual site name, plain help title, and NO questions-and-answers promise anywhere for it.
        assert.ok(full.body.includes(`${noFaq.name} help`), `no-FAQ site (${noFaq.name}) title uses its actual name`);
        assert.ok(!full.body.includes(`${noFaq.name} help: questions and answers`), `no-FAQ site (${noFaq.name}) is not promised questions and answers`);
        // Article questions stay verbatim.
        const firstArticle = catalog.articles[0];
        assert.ok(firstArticle && full.body.includes(firstArticle.question), 'article questions stay verbatim');
        console.log('seo-discovery: ok');
    } finally { server.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
