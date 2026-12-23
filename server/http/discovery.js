'use strict';

/**
 * Crawl artifacts for openvibe.help, built with openvibe-shared/seo: robots.txt, sitemap.xml, llms.txt and
 * llms-full.txt, and the home page's JSON-LD. The public pages are for search engines and AI crawlers; sign-in,
 * the API, a person's tickets and the support queue are not.
 *
 * The sitemap and llms-full.txt are two renderings of one list (publicPages), so a page can never be in one and
 * missing from the other — including the help centre itself: every site and every question is a page here, which
 * is exactly what makes the answers findable.
 */
const fs = require('fs');
const path = require('path');
const seo = require('openvibe-shared/seo');
const cache = require('openvibe-shared/cache-policy');
const { asyncRouter } = require('./router');
const { REPLY_WHERE } = require('../tickets/tickets');

const SITE_NAME = 'OpenVibe.Help';
const DESCRIPTION = 'OpenVibe.Help is the help and support centre for every OpenVibe site: search the answers each site gives about itself, browse them by site, and open a support ticket that stays one conversation.';
const DISALLOW = ['/auth/', '/api/', '/tickets', '/staff'];

function dayOf(ts) {
    const m = String(ts == null ? '' : ts).match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : null;
}
function siteUpdated() {
    try { return dayOf(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'STATUS.json'), 'utf8')).updated); } catch { return null; }
}

function homeJsonLd(config) {
    const site = String(config.baseUrl).replace(/\/+$/, '');
    return [
        seo.jsonLd.website({ name: SITE_NAME, url: site, description: DESCRIPTION, searchUrl: `${site}/search?q={q}` }),
        seo.jsonLd.softwareApp({ name: SITE_NAME, url: site, description: DESCRIPTION, category: 'BusinessApplication', keywords: 'openvibe help, openvibe support, help center, support tickets, troubleshooting' }),
        seo.jsonLd.webPage({ name: SITE_NAME, url: `${site}/`, description: DESCRIPTION, siteUrl: site }),
    ];
}

/**
 * Every public page, in the order a crawler should read them: the site's own pages, then one per catalog site, then
 * one per question. Each entry carries its own title and one-line text, so the sitemap and llms-full.txt are two
 * renderings of this one list and cannot drift apart.
 */
function publicPages(catalog) {
    // Directory coverage is every site; answers coverage is only the sites that publish FAQs (the rest say
    // "No questions yet" on their page) — the index copy must distinguish the two, never promise answers
    // for every site.
    const faqCount = (s) => (((catalog.bySite && (catalog.bySite.get(s.id) || catalog.bySite.get(s.domain))) || catalog.articles.filter((a) => a.site === s.domain || a.site === s.id)).length);
    const withFaqs = catalog.sites.filter((s) => faqCount(s) > 0).length;
    const static_ = [
        { path: '/', changefreq: 'weekly', priority: 1.0, title: 'OpenVibe.Help: help pages for every OpenVibe site', text: `Search the published answers, browse every one of the ${catalog.sites.length} sites one by one, or open a support ticket that stays one conversation.` },
        { path: '/sites', changefreq: 'weekly', priority: 0.9, title: 'Every OpenVibe site explained', text: `${catalog.sites.length} OpenVibe sites with what each one is and whether it is live yet; ${withFaqs} of them publish questions and answers here.` },
        { path: '/search', changefreq: 'weekly', priority: 0.7, title: 'Search the help centre', text: 'Search the published answers of every site that has them, and the whole network through OpenVibe.Search.' },
        { path: '/docs', changefreq: 'monthly', priority: 0.5, title: 'OpenVibe.Help API guide', text: 'Find sites and answers with the public JSON API, and read the authentication rules for private support tickets.' },
        { path: '/abuse', changefreq: 'monthly', priority: 0.5, title: 'Report abuse on OpenVibe', text: 'Where to report abuse or a copyright problem on any OpenVibe site, and the rules reports are judged by.' },
        { path: '/updates', changefreq: 'daily', priority: 0.5, title: `What shipped on ${SITE_NAME}`, text: 'This site\'s update log, from the network changelog feed.' },
    ];
    const sites = catalog.sites.map((s) => {
        // FAQ wording only when the site actually has questions here — the site page itself says "No
        // questions yet" for the rest, and llms-full must not promise answers the page does not have.
        const faqs = (catalog.bySite && (catalog.bySite.get(s.id) || catalog.bySite.get(s.domain))) || catalog.articles.filter((a) => a.site === s.domain || a.site === s.id);
        return {
            path: `/sites/${s.id}`, changefreq: 'weekly', priority: s.live ? 0.8 : 0.6,
            title: faqs.length ? `${s.name} help: questions and answers` : `${s.name} help`, text: `${s.state === 'live' ? 'Live' : 'Coming'}: ${s.oneLine} ${s.description || ''}`.trim(),
        };
    });
    const articles = catalog.articles.map((a) => ({
        path: a.path, changefreq: 'monthly', priority: 0.5,
        title: a.question, text: `${a.answer} (Answered by ${a.siteName}.)`,
    }));
    return [...static_, ...sites, ...articles];
}

/** The absolute URLs IndexNow is told about: every public page in the sitemap/llms list on this site's host. */
function indexNowUrls(config, catalog) {
    const site = String(config.baseUrl).replace(/\/+$/, '');
    return publicPages(catalog).map((p) => `${site}${p.path}`);
}

function createDiscoveryRoutes(ctx) {
    const { config, catalog } = ctx;
    const r = asyncRouter();
    const site = String(config.baseUrl).replace(/\/+$/, '');
    const abs = (p) => `${site}${p}`;
    const TEXT = cache.htmlHeaders({ maxAge: 3600 });
    const pages = publicPages(catalog);
    const withFaqs = catalog.sites.filter((s) => (((catalog.bySite && (catalog.bySite.get(s.id) || catalog.bySite.get(s.domain))) || []).length > 0)).length;
    const commandLine = () => `## Command line

Public help JSON and Markdown with curl and jq:

\`\`\`sh
curl -fsS "${abs('/api/v1/sites')}" | jq '.count'
curl -fsS "${abs('/api/v1/sites/openvibe.live')}" | jq '{name, state, questions: (.faq | length)}'
curl -fsS "${abs('/api/v1/articles?q=live')}" | jq '.articles[0] | {question, url}'
curl -fsS -H "Accept: text/markdown" "${abs('/docs')}" | head -20
\`\`\`
`;

    r.get('/robots.txt', (_req, res) => {
        res.type('text/plain').set('Cache-Control', TEXT).send(
            '# openvibe.help: the public pages are for search and AI crawlers; sign-in, the API and tickets are not.\n'
            + seo.robotsTxt({ sitemaps: [abs('/sitemap.xml')], disallow: DISALLOW })
            + `# Agent manifest: ${abs('/.well-known/agent.json')}\n`);
    });

    // The public answers as RSS and Atom through openvibe-shared/seo.feedXml; the content's revision date from
    // STATUS.json is the feed's stable updated value (never the boot clock).
    const feedStamp = () => siteUpdated() || '1970-01-01T00:00:00.000Z';
    function feedItems() {
        return catalog.articles.slice(0, 50).map((a) => {
            const url = abs(a.path);
            return {
                title: String(a.question || 'Answer').slice(0, 160),
                link: url,
                guid: url,
                description: `${String(a.answer || '').replace(/\s+/g, ' ').trim().slice(0, 400)} (Answered by ${a.siteName}.)`.slice(0, 500),
                published: feedStamp(),
                updated: feedStamp(),
            };
        });
    }
    const sendFeed = (req, res, format) => {
        const items = feedItems();
        const body = seo.feedXml({
            title: 'OpenVibe.Help — answers',
            link: abs('/sites'),
            description: DESCRIPTION,
            language: 'en',
            publisher: { name: SITE_NAME, url: abs('/') },
            updated: feedStamp(),
            selfUrl: abs(format === 'rss' ? '/feed.xml' : format === 'atom' ? '/feed.atom' : '/feed.json'),
            items,
        }, { format });
        const etag = `"${require('crypto').createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
        res.type(format === 'rss' ? 'application/rss+xml' : format === 'atom' ? 'application/atom+xml' : 'application/feed+json').set('Cache-Control', 'public, max-age=300').set('ETag', etag);
        const inm = req.headers && req.headers['if-none-match'];
        if (inm && String(inm).split(',').some((t) => t.trim() === etag || t.trim() === `W/${etag}`)) return res.status(304).end();
        return res.send(body);
    };
    r.get('/feed.xml', (req, res) => sendFeed(req, res, 'rss'));
    r.get('/feed.atom', (req, res) => sendFeed(req, res, 'atom'));
    r.get('/feed.json', (req, res) => sendFeed(req, res, 'json'));

    // Every one of Help's own pages is linked at its Markdown twin (AGT-5; openvibe-shared 4.108.0 leaves /api/ paths
    // and other sites' links as they are). What an agent may skip for a shorter context is in `optional`, last.
    r.get('/llms.txt', (_req, res) => {
        const llms = seo.llmsTxt({
            name: SITE_NAME,
            markdown: true,
            base: site,
            summary: 'OpenVibe.Help: the help centre for every OpenVibe site. Search the answers each site publishes about itself, browse them site by site, or open a support ticket — every answer links back to the site it came from.',
            details: `Every site and every published question is a page: /sites lists them, /sites/<domain> is one site with its pillars and, where it publishes them, its questions, and /a/<domain>/<slug> is one question with its answer. /search searches those answers and the network through OpenVibe.Search. Signed in, a person can open a support ticket; the ticket and its conversation are private to them (and to OpenVibe staff). ${REPLY_WHERE} Every page is server-rendered and readable without JavaScript.`,
            sections: [
                { title: 'Start here', links: [
                    { title: 'OpenVibe.Help', url: abs('/'), note: 'search the published answers, browse every site one by one, open a support ticket' },
                    { title: 'Every OpenVibe site', url: abs('/sites'), note: `${catalog.sites.length} sites with their state; ${withFaqs} of them publish answers here` },
                    { title: 'Search', url: abs('/search?q=help'), note: 'the help articles and the network, in two sections' },
                    { title: 'API guide', url: abs('/docs'), note: 'public reads, private tickets and OpenAPI' },
                    { title: 'Report abuse', url: abs('/abuse'), note: 'the abuse and copyright addresses and the rules' },
                    { title: `What shipped on ${SITE_NAME}`, url: abs('/updates') },
                ] },
                { title: 'Sites', links: catalog.sites.map((s) => ({ title: s.name, url: abs(`/sites/${s.id}`), note: `${s.live ? 'live' : 'coming'} — ${s.oneLine}` })) },
                { title: 'Machine-readable', links: [
                    { title: 'Every site (JSON)', url: abs('/api/v1/sites') },
                    { title: 'One site (JSON)', url: abs(`/api/v1/sites/${catalog.sites[0] ? catalog.sites[0].id : 'openvibe.network'}`) },
                    { title: 'The articles (JSON, ?q= ranks them)', url: abs('/api/v1/articles?q=live') },
                    { title: 'OpenAPI description', url: abs('/openapi.json'), note: 'this service\'s public API' },
                    { title: 'Agent descriptor', url: abs('/.well-known/agent.json'), note: 'API, OpenAPI, MCP and policy' },
                    { title: 'MCP servers', url: abs('/.well-known/mcp.json'), note: 'the OpenVibe network MCP server' },
                    { title: 'Release metadata (JSON)', url: abs('/release.json') },
                ] },
            ],
            // llmstxt.org's "## Optional": what an agent may skip when it needs a shorter context.
            optional: [
                { title: 'Feeds', url: abs('/feed.xml'), note: `RSS, Atom at ${abs('/feed.atom')} and JSON Feed at ${abs('/feed.json')}` },
                { title: 'Sitemap', url: abs('/sitemap.xml') },
                { title: 'Full text for language models', url: abs('/llms-full.txt') },
                { title: 'OpenVibe.Search', url: 'https://search.openvibe.network', note: 'the network\'s own index, the "From across OpenVibe" half of /search' },
                { title: 'OpenVibe.Services', url: 'https://openvibe.services', note: 'apps, keys and capability grants' },
                { title: 'OpenVibe.Community', url: 'https://openvibe.community', note: 'community forums and discussion for every site' },
                { title: 'OpenVibe.Network', url: 'https://openvibe.network', note: 'accounts, apps and grants' },
                { title: 'The OpenVibe network for agents', url: 'https://openvibe.network/agents', note: 'every site and tool, MCP tools and CLI recipes' },
            ],
        });
        res.type('text/plain').set('Cache-Control', TEXT).send(`${llms}\n${commandLine()}`);
    });

    r.get('/llms-full.txt', (_req, res) => {
        const entries = pages.map((p) => ({ url: p.path, title: p.title, text: p.text }));
        res.type('text/plain').set('Cache-Control', TEXT).send(seo.llmsFull({
            site: SITE_NAME,
            summary: 'Every public page of OpenVibe.Help, one line each: the site, and every question each site answers about itself.',
            base: site,
            maxBytes: 256 * 1024,
            sections: [
                { title: 'Pages', pages: entries },
                { title: 'Command line', pages: [{ title: 'curl and jq recipes', url: abs('/llms.txt'), text: commandLine().replace(/^## Command line\n\n/, '') }] },
            ],
        }));
    });

    r.get('/sitemap.xml', (_req, res) => {
        const lastmod = siteUpdated();
        const urls = pages.map((e) => ({ loc: abs(e.path), ...(lastmod ? { lastmod } : {}), changefreq: e.changefreq, priority: e.priority }));
        res.type('application/xml').set('Cache-Control', TEXT).send(seo.sitemapXml(urls));
    });

    return r;
}

module.exports = { createDiscoveryRoutes, homeJsonLd, publicPages, indexNowUrls, DESCRIPTION, SITE_NAME };
