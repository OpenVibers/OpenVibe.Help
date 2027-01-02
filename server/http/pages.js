'use strict';

/**
 * Public pages: the help centre generated from OpenVibe.Contracts (home, /sites, one site, one question) and the
 * support side (/search, /tickets, one ticket, /staff, the update log). Crawl artifacts are http/discovery.js.
 *
 * Every page is server-rendered and complete without JavaScript — forms are plain POSTs and the search box is a
 * GET — through openvibe-shared/shell (render/layout.js). Nothing here is hand-written copy: the sites, the one
 * lines, the pillars and every question and answer come from the manifests (server/catalog.js), and each page says
 * which manifest it read. A signed-in write must come from openvibe.help itself, as in the API.
 */
const express = require('express');
const ovServe = require('openvibe-shared/serve');
const frame = require('openvibe-shared/frame');
const showcase = require('openvibe-shared/showcase');
const kit = require('openvibe-shared/kit');
const icons = require('openvibe-shared/ov-icons');
const seo = require('openvibe-shared/seo');
const legal = require('openvibe-shared/legal');
const cache = require('openvibe-shared/cache-policy');
const { asyncRouter } = require('./router');
const { createDiscoveryRoutes, homeJsonLd } = require('./discovery');
const { sameOrigin } = require('./principal');
const { html, raw, render, table, notice, time, badge } = require('../render/html');
// The short home (the owner's rule, 2026-10-30): folds for the parts a reader rarely needs. The site list is one
// list of links (the pick chips and the picked card below them read as the same list twice; removed 2026-10-31).
const { foldBlock } = require('../render/short');
const { send } = require('../render/layout');
const { searchArticles, markTerms } = require('../search');
const tickets = require('../tickets/tickets');
const store = require('../tickets/store');
const safety = require('../tickets/safety');
const { compactTicketPath, ticketPrefillFromPath, ticketQuery } = require('../tickets/return-path');
const { isStaff } = require('../tickets/staff');
const guest = require('../tickets/guest');

const SITE_NAME = 'OpenVibe.Help';
const TAGLINE = 'Answers, support and a way to reach people.';
const PAGE_LIMIT = 50;

const STATE_KIND = { open: 'info', waiting: 'warn', solved: 'ok' };
const STATE_TEXT = { open: 'open', waiting: 'waiting', solved: 'solved' };
const SITE_STATE_KIND = { live: 'ok', coming: '' };
const SITE_STATE_TEXT = { live: 'live', coming: 'coming' };

/** Plain text exactly as it was typed: escaped by the template, line breaks kept by the stylesheet. */
const textBlock = (t) => html`<p class="txt">${t}</p>`;
/**
 * Whether a site's page already shows its one line. The line is what the site list, the home cards, the API's `what`
 * and llms.txt say the site does; a service site's own `what` is often in neither its tagline nor its description,
 * so the page someone opened from that line used to leave it out (openvibe.live, 12-21).
 */
const shownWhat = (site) => !site.oneLine || `${site.tagline || ''}\n${site.description || ''}`.includes(site.oneLine);
const truncate = (s, n) => (String(s == null ? '' : s).length > n ? `${String(s).slice(0, n - 1).trimEnd()}…` : String(s == null ? '' : s));
const waitingFor = (since) => {
    const hours = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 3600000));
    return hours < 1 ? 'under an hour' : hours < 48 ? `${hours} hour${hours === 1 ? '' : 's'}` : `${Math.floor(hours / 24)} days`;
};

// Stated where the answers and the sites are listed: there is no ad or promoted slot in either (outcome 5). It is a
// fact about how the catalog is built, not a slogan: every entry comes from OpenVibe.Contracts, in the site's words.
const NO_PROMOTED = 'No promoted or sponsored answers or sites: every entry comes from OpenVibe.Contracts, in its site\'s own words, and no one can pay for a place.';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A date as a reader says it ("30 Oct 2026"), UTC so the page reads the same in every time zone. */
function shortDate(iso) {
    const d = new Date(iso);
    return Number.isFinite(d.getTime()) ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : '';
}

/** A measured reply time, in words: under a minute, minutes, hours, days. No number is made up. */
function replyTime(ms) {
    if (!Number.isFinite(ms)) return '';
    const minutes = Math.round(ms / 60_000);
    if (minutes < 1) return 'under a minute';
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours < 24) return rest ? `${hours} h ${rest} min` : `${hours} h`;
    const days = Math.floor(hours / 24);
    const spare = hours % 24;
    return spare ? `${days} d ${spare} h` : `${days} d`;
}

/**
 * The page's JSON-LD in one script: every node in one @graph, so a page carries exactly one JSON-LD script.
 * The nodes keep their own fields; only their own @context goes, because the graph carries it once.
 */
const oneGraph = (nodes) => {
    const graph = nodes.filter(Boolean).map((n) => { const c = { ...n }; delete c['@context']; return c; });
    return [{ '@context': 'https://schema.org', '@graph': graph }];
};

function createPageRoutes(ctx) {
    const { config, s, catalog, search, terms } = ctx;
    const r = asyncRouter();
    // The pages' forms are plain POSTs (no JavaScript): urlencoded only, and small — a ticket is text.
    r.use(express.urlencoded({ extended: false, limit: '64kb' }));
    const PUBLIC_CACHE = cache.htmlHeaders({ maxAge: 300 });
    const page = (req, res, o, status = 200) => send(res, status, { viewer: req.viewer, config, path: req.originalUrl, ...o });
    const signedIn = (req) => req.viewer && req.viewer.kind === 'user' && req.viewer.subject;
    const staffViewer = (req) => isStaff(req.viewer);
    const requesterOf = (req) => `user:${req.viewer.subject}`;
    const base = () => String(config.baseUrl).replace(/\/+$/, '');

    // ── Small pieces ─────────────────────────────────────────
    const siteBadge = (state) => badge(SITE_STATE_TEXT[state] || state, SITE_STATE_KIND[state] || '');
    const ticketBadge = (state) => badge(STATE_TEXT[state] || state, STATE_KIND[state] || '');

    /** Where a page's text came from: the manifests it was read from, and when. */
    const provenance = (p, { compact = false } = {}) => {
        const files = p.manifests || (p.manifest ? [p.manifest] : []);
        return html`<p class="prov small muted">Generated from <a href="${p.url}" rel="noopener nofollow">${p.source || p.name}</a>${files.length ? html` · ${files.map((f, i) => html`${i ? ' · ' : ''}<code>${f}</code>`)}` : ''}${compact ? '' : html` · read ${time(catalog.generatedAt)}`}</p>`;
    };

    const signInPrompt = (what, next) => html`<div class="notice signin-prompt"><p>${what}</p><p><a class="sc-btn sc-primary" href="/auth/login?next=${encodeURIComponent(next)}">Sign in with OpenVibe</a></p></div>`;

    /**
     * The ticket promise: what a reader gets back, and the first-reply time this service has measured. The number is
     * the median over its own help_messages rows (server/tickets/store.js replyStats); until a ticket has had a staff
     * reply it says so. Never a target typed in by hand.
     */
    const ticketPromise = (stats) => {
        const sample = stats && stats.answered && stats.answered < 5 ? ` (${stats.answered} ticket${stats.answered === 1 ? '' : 's'} so far)` : '';
        const measured = stats && stats.answered
            ? html`<strong>Median first reply: ${replyTime(stats.medianMs)}${sample}.</strong>`
            : html`<strong>First-reply time: not enough data yet.</strong>`;
        return notice(html`Tickets go to the OpenVibe team, not a bot; the conversation stays on this ticket. ${tickets.REPLY_WHERE} ${measured}`, 'info');
    };
    const measuredReplies = async () => {
        // A read that failed is not the same as no reply: the page then says "not measured yet" and stops there.
        try { return await store.replyStats(s); } catch { return { answered: 0, medianMs: null, unknown: true }; }
    };

    const searchForm = (q = '', { big = false } = {}) => html`<form class="search-form${big ? ' search-big' : ''}" method="get" action="/search" role="search">
<label class="sr-only" for="q">Search the help centre</label>
<input id="q" name="q" type="search" value="${q}" placeholder="Search every OpenVibe site: how a feature works, what a price is, what is not working" maxlength="200" required>
<button class="sc-btn sc-primary" type="submit">Search</button>
</form>`;

    // ── Home ─────────────────────────────────────────────────
    /** Contact support: the form itself is /tickets/new, and a visitor who is not signed in is asked to sign in. */
    function contactBlock(req, replies) {
        if (!signedIn(req)) {
            return html`<div class="card">${signInPrompt('To open a ticket', '/tickets/new')}
${ticketPromise(replies)}
<p class="small muted">A ticket is one conversation with the people who run OpenVibe, kept in your account — not an inbox you lose. Signing in also lets you see and answer it later.</p>
${config.guest.enabled ? html`<p><a class="sc-btn" href="/tickets/new#guest">Send it without an account</a></p>` : ''}</div>`;
        }
        return html`<div class="card">${ticketPromise(replies)}
<p class="small muted">Signed in as <strong>${req.viewer.displayName || req.viewer.username || 'you'}</strong>.</p>
<p><a class="sc-btn sc-primary" href="/tickets/new">Open a ticket</a> <a class="sc-btn" href="/tickets">Your tickets</a></p></div>`;
    }

    r.get('/', async (req, res) => {
        const live = catalog.sites.filter((x) => x.live);
        // Real figures only: the catalog's own counts, and tickets solved once there are any.
        const answersBySite = new Map();
        for (const a of catalog.articles) answersBySite.set(a.site, (answersBySite.get(a.site) || 0) + 1);
        const features = catalog.sites.reduce((n, x) => n + ((x.pillars && x.pillars.length) || 0), 0);
        let solved = 0;
        try { solved = (await store.staffCounts(s)).solved; } catch { /* the figure is left out, never guessed */ }
        const replies = await measuredReplies();
        const n = (v) => Number(v).toLocaleString('en-US');
        const stats = [[`${n(live.length)} sites`, 'live, every one with its own page here'], [`${n(catalog.articles.length)} answers`, 'each in the site\'s own words, linked back']];
        if (features) stats.push([`${n(features)} features`, 'described by the sites that run them']);
        if (solved) stats.push([`${n(solved)} tickets`, 'solved by the people who run OpenVibe']);
        const hero = showcase.hero({
            eyebrow: `${SITE_NAME} · ${TAGLINE}`,
            title: 'Search for answers about any OpenVibe site,',
            accent: 'browse help by product, or open a support ticket.',
            lede: `Each answer comes from the site's own manifest, kept word for word, with a link back to where it was read: search every site or browse one by one, and open a ticket that stays one conversation.`,
            actions: signedIn(req)
                ? [{ label: 'Your tickets', href: '/tickets' }, { label: 'Open a ticket', href: '/tickets/new', primary: true }]
                : [{ label: 'Search the answers', href: '#search', primary: true }, config.guest.enabled ? { label: 'Open a ticket', href: '/tickets/new' } : { label: 'Sign in to open a ticket', href: '/auth/login?next=%2Ftickets%2Fnew' }],
            note: `Open source (AGPL-3.0). ${catalog.sites.length} sites in the catalog${live.length === catalog.sites.length ? ', every one live' : `: ${live.length} live, ${catalog.sites.length - live.length} still coming`}.`,
            html: `<dl class="help-stats">${stats.map(([dt, dd]) => `<div><dt>${dt}</dt><dd>${dd}</dd></div>`).join('')}</dl>`,
        });
        // The questions shown with their answers are FAQPage data too: the same words, verbatim from the manifests.
        const faqLd = catalog.popular.length ? { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: catalog.popular.map((a) => ({ '@type': 'Question', name: a.question, acceptedAnswer: { '@type': 'Answer', text: a.answer } })) } : null;
        page(req, res, {
            index: true, cache: signedIn(req) ? null : PUBLIC_CACHE,
            view: { kind: 'page', id: 'home' },
            jsonLd: faqLd ? [...homeJsonLd(config), faqLd] : homeJsonLd(config),
            description: `Search the answers of every OpenVibe site, browse them one by one, or open a support ticket that stays one conversation.`,
            styles: [showcase.STYLESHEET],
            body: html`${raw(hero)}
<section class="sc-sec" id="search" aria-labelledby="h-search"><h2 id="h-search">Search the help centre</h2>
<p class="sc-lede">One box over every site's answers, and over the whole OpenVibe network.</p>
${searchForm()}</section>
<section class="sc-sec" id="sites" aria-labelledby="h-sites"><h2 id="h-sites">Browse by site</h2>
<p class="sc-lede">Live sites first; each name opens that site's page, with its own words and its own questions.</p>
<p class="small muted">${NO_PROMOTED}</p>
<ul class="site-cards">${catalog.sites.map((x) => html`<li data-ov-view="help:site:${x.id}"><a class="site-card${x.live ? '' : ' coming'}" href="/sites/${x.id}"><span class="site-card-top"><b>${x.shortName}</b><span class="site-state">${x.live ? 'live' : 'coming'}</span></span><span class="site-card-line">${x.oneLine}</span>${answersBySite.get(x.domain) ? html`<span class="site-card-count">${String(answersBySite.get(x.domain))} ${answersBySite.get(x.domain) === 1 ? 'answer' : 'answers'}</span>` : ''}</a></li>`)}</ul>
<p class="small"><a href="/sites">All ${catalog.sites.length} sites, with what each one is</a></p></section>
${raw(foldBlock({
    id: 'popular',
    head: '<h2 id="h-popular">Popular questions</h2>',
    html: render(html`<section class="sc-sec" aria-labelledby="h-popular"><h2>Popular questions</h2>
<p class="sc-lede">One question from each site in turn, answered the way the site answers it in its own manifest.</p>
<div class="q-faq">${catalog.popular.map((a) => html`<details><summary data-ov-view="help:question:${a.path}"><span>${a.question}</span><span class="q-meta"><span class="q-site">${String(a.siteName).replace(/^OpenVibe\./, '')}</span><span class="q-views" data-ov-view-count></span></span></summary><p>${a.answer}</p><p class="small"><a href="${a.path}">The answer's own page</a> · <a href="/sites/${a.site}">Every ${String(a.siteName).replace(/^OpenVibe\./, '')} question</a></p></details>`)}</div>
<p class="small"><a href="/sites">Every question, site by site</a></p></section>`),
}))}
<section class="sc-sec" aria-labelledby="h-contact"><h2 id="h-contact">Contact support</h2>
<p class="sc-lede">Nothing here answered it? Open a ticket: you and the people who run OpenVibe, in one thread.</p>
${contactBlock(req, replies)}</section>
${raw(foldBlock({
    id: 'network',
    head: '<h2 id="h-network">Part of OpenVibe</h2>',
    html: showcase.network({ service: 'help' }),
}))}`,
        });
    });

    // ── The sites ────────────────────────────────────────────
    r.get('/sites', (req, res) => {
        const group = (state, title, lede) => {
            const list = catalog.sites.filter((x) => x.state === state);
            if (!list.length) return '';
            return html`<section class="sc-sec" aria-labelledby="h-${state}"><h2 id="h-${state}">${title}</h2><p class="sc-lede">${lede}</p>
<ul class="site-list">${list.map((x) => html`<li><a href="/sites/${x.id}" data-ov-view="help:site:${x.id}"><b>${x.name}</b></a> <span class="muted">${x.oneLine}</span> <span class="small"><a href="${x.url}" rel="noopener nofollow">${x.domain}</a></span></li>`)}</ul></section>`;
        };
        page(req, res, {
            index: true, cache: PUBLIC_CACHE,
            styles: ['kit.css'],
            view: { kind: 'page', id: 'sites' },
            title: 'Every OpenVibe site',
            description: `${catalog.sites.length} OpenVibe sites with what each one is, whether it is live yet, and its own questions and answers.`,
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Sites' }],
            jsonLd: [
                seo.jsonLd.breadcrumbs([{ name: 'OpenVibe.Help', url: `${base()}/` }, { name: 'Sites', url: `${base()}/sites` }]),
                seo.jsonLd.itemList('OpenVibe sites', catalog.sites.map((x) => ({ name: x.name, url: `${base()}/sites/${x.id}`, description: x.oneLine })), { url: `${base()}/sites` }),
            ],
            body: html`<h1>Every OpenVibe site</h1>
<p class="sc-lede">${catalog.sites.length} OpenVibe sites, ${catalog.sites.every((x) => x.live) ? 'every one open today' : `${catalog.sites.filter((x) => x.live).length} open today`}. Each card says what the site is for, and the site's own answers follow on its page. The manifest source and read time sit with the card details.</p>
<p class="small muted">${NO_PROMOTED}</p>
${raw(kit.fold({ id: 'sites-source', title: 'Source and version', body: render(provenance(catalog.source)) }))}
${group('live', 'Live', 'These answer today.')}
${group('coming', 'Coming', 'Registered in the catalog, not serving yet, or serving something else for now.')}`,
        });
    });

    // Sites that moved address: the old id → the site it is now (AI's product site is OpenVibe.Exchange).
    const MOVED_SITES = { 'ai.openvibe.services': 'openvibe.exchange' };
    r.get('/sites/:id', (req, res) => {
        const site = catalog.get(req.params.id);
        // A site that moved address (ai.openvibe.services is openvibe.exchange now; Search Console still asked for the old
        // one, 12-09): the one site run by the same service, by the old address's first label, answers with a 301.
        if (!site) {
            const id = String(req.params.id).toLowerCase();
            const named = MOVED_SITES[id] && catalog.get(MOVED_SITES[id]) ? [catalog.get(MOVED_SITES[id])] : [];
            const label = id.split('.')[0];
            const moved = named.length ? named : /^[a-z][a-z0-9-]{0,30}$/.test(label) ? catalog.sites.filter((s) => s.service === label) : [];
            if (moved.length === 1 && moved[0].id !== req.params.id) return res.redirect(301, `/sites/${encodeURIComponent(moved[0].id)}`);
        }
        if (!site) return page(req, res, {
            title: 'No such site', crumbs: [{ label: 'Home', href: '/' }, { label: 'Sites', href: '/sites' }, { label: 'Not found' }],
            body: html`<h1>No such site</h1><p class="muted">The catalog has no site <code>${truncate(String(req.params.id), 80)}</code>. <a href="/sites">See all ${catalog.sites.length} sites</a>.</p>`,
        }, 404);
        const articles = catalog.bySite.get(site.id) || [];
        const faqPairs = articles.map((a) => ({ q: a.question, a: a.answer }));
        // The network's own status page is the public read of whether a service is serving. A site that is not live
        // links there in one line instead of reporting a health state Help does not own.
        const statusHref = site.service ? `${config.statusUrl}#svc-${site.service}` : config.statusUrl;
        page(req, res, {
            index: true, cache: PUBLIC_CACHE,
            view: { kind: 'site', id: site.id },
            // "Help with Search", not "Search": the bare name of the OpenVibe.Search page read exactly like Help's own
            // search page in titles and results (2026-10-17).
            title: `Help with ${site.name}`,
            description: truncate(site.oneLine || site.description, 160),
            styles: ['kit.css'],
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Sites', href: '/sites' }, { label: site.name }],
            jsonLd: [
                seo.jsonLd.breadcrumbs([{ name: 'OpenVibe.Help', url: `${base()}/` }, { name: 'Sites', url: `${base()}/sites` }, { name: site.name, url: `${base()}/sites/${site.id}` }]),
                faqPairs.length ? seo.jsonLd.faq(faqPairs) : null,
            ],
            body: html`<h1>${site.name} ${siteBadge(site.state)}</h1>
${site.tagline ? html`<p class="sc-lede">${site.tagline}</p>` : ''}
${shownWhat(site) ? '' : textBlock(site.oneLine)}
${site.description ? textBlock(site.description) : ''}
${site.state === 'live'
        ? html`<p class="site-links"><a class="sc-btn sc-primary" href="${site.url}" rel="noopener nofollow">Open ${site.domain}</a>
<a class="sc-btn" href="${site.updatesUrl}" rel="noopener nofollow">What shipped on ${site.name}</a></p>`
        : notice(html`${site.name} is not serving yet. <a href="${statusHref}" rel="noopener nofollow">See its status on the OpenVibe status page</a>.`, 'warn')}
${raw(kit.fold({ id: 'site-source', title: 'Source and version', body: render(provenance(site.provenance)) }))}

${site.pillars.length ? html`<section class="sc-sec" aria-labelledby="h-pillars"><h2 id="h-pillars">${site.state === 'live' ? 'What you can do' : 'What it will do'}</h2>
<ul class="pillars">${site.pillars.map((p) => html`<li><b>${p.title}</b>${p.text ? html` <span class="muted">${p.text}</span>` : ''}</li>`)}</ul></section>` : ''}

<section class="sc-sec" aria-labelledby="h-faq"><h2 id="h-faq">Questions</h2>
${articles.length
        ? html`<p class="sc-lede">${articles.length} question${articles.length === 1 ? '' : 's'} this site answers about itself. Each one has its own page, so it can be linked and found on its own.</p>
${articles.map((a) => html`<article class="faq-item" id="${a.anchor}" data-ov-view="help:question:${a.path}">
<h3><a href="${a.path}">${a.question}</a></h3>
${textBlock(a.answer)}
<p class="small"><a href="${a.path}">Open this question on its own page</a><span class="q-views" data-ov-view-count></span></p></article>`)}`
        : raw(kit.empty({ icon: 'chat', title: 'No questions yet', text: `Nobody has written answers for ${site.name || site.domain} here yet.${site.state === 'coming' ? ' The site is still being built.' : ''} Ask us and we'll answer, or look around ${site.domain} itself.`, action: { href: '/tickets/new', label: 'Ask us instead', icon: 'mail' } }))}
</section>`,
        });
    });

    // ── One question, one page (SEO title = the question) ────
    r.get('/a/:site/:slug', async (req, res) => {
        const article = catalog.article(req.params.site, req.params.slug);
        if (!article) return page(req, res, {
            title: 'No such question', crumbs: [{ label: 'Home', href: '/' }, { label: 'Sites', href: '/sites' }, { label: 'Not found' }],
            body: html`<h1>No such question</h1>${raw(kit.empty({ icon: 'search', title: 'No such question', text: `No answer here for ${truncate(`${req.params.site}/${req.params.slug}`, 90)}.`, action: { href: '/sites', label: 'See every site', icon: 'grid' } }))}`,
            styles: ['kit.css'],
        }, 404);
        const site = catalog.get(article.site);
        const domain = site ? html`<a href="${site.url}" rel="noopener nofollow">${article.site}</a>` : article.site;
        const answerHtml = render(textBlock(article.answer));
        let linkedAnswer = { html: answerHtml, mentions: [] };
        if (terms && typeof terms.matcher === 'function') {
            const matcher = await terms.matcher().catch(() => null);
            if (matcher) linkedAnswer = terms.linkHtml(answerHtml, { matcher, self: `${base()}${article.path}`, density: 60 });
        }
        const articleLd = seo.jsonLd.article({ headline: article.question, url: `${base()}${article.path}`, description: truncate(article.answer, 160) });
        if (linkedAnswer.mentions.length) articleLd.mentions = terms.jsonLd(linkedAnswer.mentions);
        page(req, res, {
            index: true, cache: PUBLIC_CACHE, styles: ['kit.css'],
            view: { kind: 'question', id: article.path },
            title: article.question,
            description: truncate(article.answer, 160),
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Sites', href: '/sites' }, { label: article.siteName, href: `/sites/${article.site}` }, { label: truncate(article.question, 60) }],
            jsonLd: oneGraph([
                articleLd,
                // The answer is the site's own editorial manifest text, so it is not eligible for QAPage (nor a one-item
                // FAQPage); keep Article and breadcrumbs. The home keeps FAQPage.
                seo.jsonLd.breadcrumbs([{ name: 'OpenVibe.Help', url: `${base()}/` }, { name: article.siteName, url: `${base()}/sites/${article.site}` }, { name: article.question, url: `${base()}${article.path}` }]),
            ]),
            body: html`<article class="answer">
<h1>${article.question}</h1>
<p class="small muted answer-meta"><a href="/sites/${article.site}">${article.siteName}</a><span class="wide-only"> · ${domain}</span> · ${siteBadge(article.siteState)} · <time datetime="${catalog.generatedAt}" title="When Help last read the site's manifest"><span class="wide-only">checked </span>${shortDate(catalog.generatedAt)}</time><span class="q-views" data-ov-view-count="help:question:${article.path}"></span></p>
${raw(linkedAnswer.html)}
<p class="site-links"><a class="sc-btn" href="/sites/${article.site}">Everything ${article.siteName} answers</a>
${site ? html`<a class="sc-btn" href="${site.url}" rel="noopener nofollow">${site.domain}</a><a class="sc-btn" href="${site.updatesUrl}" rel="noopener nofollow">What shipped</a>` : ''}</p>
${raw(kit.fold({ id: 'answer-source', title: 'Where this answer comes from', body: render(provenance(article.provenance)) }))}
</article>
<section class="sc-sec" aria-labelledby="h-more"><h2 id="h-more">Other questions from ${article.siteName}</h2>
<ul class="q-list">${(catalog.bySite.get(article.site) || []).filter((a) => a.slug !== article.slug).map((a) => html`<li data-ov-view="help:question:${a.path}"><a href="${a.path}">${a.question}</a><span class="q-views" data-ov-view-count></span></li>`)}</ul></section>`,
        });
    });

    // ── Search ───────────────────────────────────────────────
    r.get('/search', async (req, res) => {
        const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
        const hits = q ? searchArticles(catalog, q, { limit: 20 }) : [];
        const network = q ? await search.search(q) : { ok: false, reason: 'no query', results: [] };
        page(req, res, {
            // Indexable, and in the sitemap: every query canonicalises to /search (the layout drops the query), so a
            // crawler keeps one page, not one per query.
            index: true, cache: PUBLIC_CACHE,
            view: { kind: 'page', id: 'search' },
            title: q ? `Search: ${truncate(q, 60)}` : 'Search',
            description: 'Search every OpenVibe site\'s own answers, and the whole network through OpenVibe.Search.',
            styles: ['kit.css'],
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Search' }],
            body: html`<h1>Search</h1>
${searchForm(q, { big: true })}
${!q ? html`<p class="sc-lede">Type something above. The first half of the answer comes from each site's own manifest; the second from <a href="${search.url}" rel="noopener nofollow">OpenVibe.Search</a>, the network's own index.</p>` : ''}
${q ? html`<section class="sc-sec" aria-labelledby="h-help"><h2 id="h-help">Help articles</h2>
<p class="small muted">${NO_PROMOTED}</p>
${hits.length
                ? html`<p class="sc-lede">${hits.length} article${hits.length === 1 ? '' : 's'} from the sites' own manifests, best match first.</p>
<ol class="results">${hits.map((h) => html`<li><a href="${h.article.path}" data-ov-view="help:question:${h.article.path}">${markTerms(h.article.question, q)}</a>
<p class="small muted">${markTerms(h.snippet, q)}</p>
<p class="small"><a href="/sites/${h.article.site}">${h.article.siteName}</a><span class="q-views" data-ov-view-count="help:question:${h.article.path}"></span></p></li>`)}</ol>`
                : raw(kit.empty({ icon: 'search', title: 'No article matches', text: `No article matches “${q}”. Try fewer or different words. If a site did not answer your question, open a ticket.`, action: { href: '/sites', label: 'Browse the sites', icon: 'grid' } }))}
</section>` : ''}
${q ? html`<section class="sc-sec" aria-labelledby="h-net"><h2 id="h-net">From across OpenVibe</h2>
${network.ok
                    ? (network.results.length
                        ? html`<p class="sc-lede">From <a href="${search.url}" rel="noopener nofollow">OpenVibe.Search</a>, the network's index of streams, clips, pastes, posts and wiki pages.</p>
<ul class="results net">${network.results.map((x) => html`<li><a href="${x.url}" rel="noopener nofollow">${x.title}</a>${x.summary ? html`<p class="small muted">${x.summary}</p>` : ''}<p class="small">${x.type ? html`<span class="badge">${x.type}</span> ` : ''}${x.owner ? html`<span class="muted">${x.owner}</span>` : ''}</p></li>`)}</ul>`
                        : html`<p class="muted">OpenVibe.Search answered, with nothing for “${q}”.</p>`)
                    : html`<p class="muted">OpenVibe.Search could not be reached just now (<span class="badge warn">${network.reason}</span>), so this page shows the help articles only. Try again in a moment.</p>`}
</section>` : ''}`,
        });
    });

    // ── Tickets ──────────────────────────────────────────────
    /** A page write must come from this site, exactly as in the API: a cross-site form must not act as the person. */
    function sameSite(req, res, back) {
        if (sameOrigin(req, config.baseUrl)) return true;
        page(req, res, {
            title: 'Not from this site',
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Not from this site' }],
            body: html`<h1>That came from somewhere else</h1><p class="muted">A signed-in page that changes something has to come from openvibe.help itself. <a href="${back}">Go back</a> and try again.</p>`,
        }, 403);
        return false;
    }

    /**
     * The same per-caller budget the API applies to opening a ticket and replying, given an HTML face. The limiter
     * writes its refusal straight to the response, so it writes to a shim and the page renders its own 429 — a person
     * using the form should not be handed problem+json. The counters, the windows and the metric are the API's: the
     * form is the same action through another door, so it cannot be a way round the limit.
     *
     * `away` answers the refusal with a 303 to that page instead (with ?after=<seconds>), for an address that must
     * never be rendered: a page at /t/<key> would carry the key in location, and the navbar's Sign in sends location.
     */
    const budgeted = (name, { away = null } = {}) => {
        const limit = ctx.limits.budget(name);
        return (req, res, next) => {
            let settled = false;
            const refusal = (body) => {
                let problem = null;
                try { problem = JSON.parse(String(body)); } catch { problem = null; }
                if (away) return res.redirect(303, `${away}?after=${Math.max(1, Number.parseInt(problem && problem.retry_after_seconds, 10) || 60)}`);
                if (problem && problem.retry_after_seconds) res.set('Retry-After', String(problem.retry_after_seconds));
                return page(req, res, {
                    title: 'Too many requests',
                    crumbs: [{ label: 'Home', href: '/' }, { label: 'Too many requests' }],
                    body: html`<h1>Too many requests just now</h1>
${notice(problem && problem.detail ? problem.detail : 'You are over the limit for this', 'warn')}
<p class="muted">Wait a moment and send it again — nothing was lost. Everything you already opened is under <a href="/tickets">your tickets</a>.</p>`,
                }, 429);
            };
            limit(req, {
                statusCode: 0,
                setHeader: () => {}, getHeader: () => undefined, removeHeader: () => {},
                end: (body) => { if (!settled) { settled = true; refusal(body); } },
            }, (err) => {
                if (settled) return undefined;
                settled = true;
                return err ? next(err) : next();
            });
            return undefined;
        };
    };

    // Static drawings for the picker, server-rendered with the rest of the page: the chevron, the picked check and
    // the dash tile of "Not about one site". They are not Font Awesome and need no script.
    const CHEVRON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M6 9.5l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const CHECK = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const DASH = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M6 12h12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

    /**
     * The site picker: one sheet of every catalog site, sorted by its one name style ("OpenVibe.Locker",
     * "OpenRe.Stream"), each row the shared app icon the menu draws, that name and the domain under it in small muted
     * text. The picked row carries a check and the field above shows the same icon and name. The search is outside
     * the scrolling list, so it stays at the top; without JavaScript the sheet and its radios still work.
     */
    function sitePicker(selected = '') {
        const chosen = catalog.byId.get(selected) || null;
        const ordered = [...catalog.sites].sort((a, b) => a.fullName.localeCompare(b.fullName));
        const row = (x) => html`<label class="site-pick-row" data-site="${x.id}" data-search="${`${x.fullName} ${x.shortName} ${x.id}`.toLowerCase()}">
<input type="radio" name="site" value="${x.id}"${chosen && chosen.id === x.id ? raw(' checked') : ''}>
${raw(icons.appHtml(x.appIcon, { size: 32 }))}
<span class="site-pick-text"><span class="site-pick-name">${x.fullName}</span><span class="site-pick-domain">${x.id}</span></span>
<span class="site-pick-check" aria-hidden="true">${raw(CHECK)}</span>
</label>`;
        return html`<details class="site-pick" aria-labelledby="site-label">
<summary class="site-pick-summary">
<span class="site-pick-current"><span class="site-pick-current-icon">${chosen ? raw(icons.appHtml(chosen.appIcon, { size: 32 })) : ''}</span>
<span class="site-pick-current-text"><span class="site-pick-name" data-site-name>${chosen ? chosen.fullName : 'Not about one site'}</span><span class="site-pick-domain" data-site-domain${chosen ? '' : raw(' hidden')}>${chosen ? chosen.id : ''}</span></span></span>
<span class="site-pick-chev" aria-hidden="true">${raw(CHEVRON)}</span>
</summary>
<div class="site-pick-panel">
<div class="site-pick-search"><label class="sr-only" for="site-search">Search sites by name or domain</label><input id="site-search" type="search" placeholder="Search by name or domain" autocomplete="off" spellcheck="false" aria-controls="site-pick-list"></div>
<div class="site-pick-list" id="site-pick-list">${ordered.map(row)}</div>
<p class="site-pick-empty" id="site-pick-empty" hidden>No site matches that search.</p>
<div class="site-pick-foot"><label class="site-pick-none"><input type="radio" name="site" value=""${chosen ? '' : raw(' checked')}><span class="site-pick-none-icon" aria-hidden="true">${raw(DASH)}</span><span class="site-pick-none-text">Not about one site</span><span class="site-pick-check" aria-hidden="true">${raw(CHECK)}</span></label></div>
</div>
</details>`;
    }

    // How long a guest ticket and its email are kept (server/tickets/retention.js), said where they are given; nothing
    // is said while the operator has set no time. A reply or a change of state starts the time again, and an email
    // kept as long as the ticket simply goes with it.
    const afterDays = (n, what) => (n > 0 ? `${n} day${n === 1 ? '' : 's'} after ${what} last changes` : '');
    const { keepDays, emailDays } = config.guest;
    const guestKept = { ticket: afterDays(keepDays, 'it'),
        email: emailDays > 0 && !(keepDays > 0 && keepDays <= emailDays) ? afterDays(emailDays, 'the ticket') : '' };
    // `formId` makes it the form without an account (server/tickets/guest.js): its own action, its one-time id and an
    // email field that may stay empty.
    const ticketForm = ({ values = {}, problem = null, formId = null } = {}) => html`<form class="card ticket-form" method="post" action="${formId ? '/tickets/guest' : '/tickets'}"${formId ? raw(' id="guest"') : ''}>
${formId ? html`<h2>Send it without an account</h2>
<p class="small muted">No sign-in and no email needed. Keep the private link to read the answer and write back. If you give an address, we send one email when staff answer.${guestKept.ticket ? ` We delete the ticket ${guestKept.ticket}.` : ''}</p>
<input type="hidden" name="form" value="${formId}"><div class="sr-only" aria-hidden="true"><label for="company">Company</label><input id="company" name="company" tabindex="-1" autocomplete="off"></div>` : ''}
${problem ? notice(problem, 'warn') : ''}
<div class="field"><span class="field-label" id="site-label">Which site is this about?</span>${sitePicker(values.site || '')}
<p class="small muted">Optional. Pick the OpenVibe site you were using, if it was one.</p></div>
${config.safetyReports.enabled && formId ? html`<p class="small muted">About safety? Sign in and send it from your account: a ticket without one cannot also go to the people who review safety reports.</p>` : ''}
${config.safetyReports.enabled && !formId ? html`<div class="field"><label for="safety_reason">Is it about safety?</label><select id="safety_reason" name="safety_reason">
<option value="">No</option>${safety.REASONS.map(([k, label]) => html`<option value="${k}"${values.safetyReason === k ? raw(' selected') : ''}>${label}</option>`)}</select>
<p class="small muted">If someone or something on a site is unsafe, pick what kind and pick the site above. We also send the site, the page and the first ${safety.DETAIL_MAX} characters you write to the people who review safety reports.</p></div>` : ''}
<div class="field"><label for="subject">Subject</label><input id="subject" name="subject" type="text" maxlength="${tickets.LIMITS.subject}" required value="${values.subject || ''}"></div>
<div class="field"><label for="message">What happened?</label><textarea id="message" name="message" rows="8" maxlength="${tickets.LIMITS.body}" required placeholder="What you did, what you expected, what happened instead.">${values.message || ''}</textarea>
<p class="small muted">Plain text, up to ${tickets.LIMITS.body} characters.</p></div>
<div class="field"><label for="page_url">Page you were on</label><input id="page_url" name="page_url" type="text" maxlength="${tickets.LIMITS.pageUrl}" value="${values.pageUrl || ''}" placeholder="https://openvibe.example/some/page">
<p class="small muted">Optional, and only useful if you have it: it is stored as text and never opened by us.</p></div>
${formId ? html`<div class="field"><label for="contact">Email (optional)</label><input id="contact" name="contact" type="email" maxlength="254" autocomplete="email" value="${values.contact || ''}">
<p class="small muted">If staff answer, this address gets one email with your private link.${guestKept.email ? ` We erase it ${guestKept.email}.` : ''}</p></div>` : ''}
<p class="ticket-submit">${raw(kit.button({ label: formId ? 'Send it without an account' : 'Open the ticket', kind: 'primary' }))}</p>
${formId ? '' : html`<p class="small"><a href="/tickets">Your tickets</a></p>`}
</form>`;

    // "Report a problem" in every site's footer (openvibe-shared footer.js) opens /tickets/new?site=<domain>&page=<url>:
    // the form starts with that site and page. A site Help does not know, or a page that is not an http(s) address of
    // at most 500 characters, is left blank; the page is stored as text and never fetched, as when typed.
    const { CHAT_REMOVAL } = tickets;
    const prefillOf = (path) => {
        const pre = ticketPrefillFromPath(path, { sites: catalog.byId });
        return { site: pre.site, pageUrl: pre.page, topic: pre.topic };
    };
    const queryOf = (pre) => ticketQuery({ site: pre.site, page: pre.pageUrl, topic: pre.topic });
    const returnPath = (pre) => compactTicketPath(`/tickets/new${queryOf(pre)}`, { sites: catalog.byId });
    r.get('/help/new', (req, res) => {
        const pre = prefillOf(req.originalUrl);
        return res.redirect(302, returnPath(pre));
    });
    r.get('/tickets/new', async (req, res) => {
        const pre = prefillOf(req.originalUrl);
        if (pre.topic === 'chat-removal') { pre.subject = CHAT_REMOVAL.subject; pre.message = CHAT_REMOVAL.message; }
        const replies = await measuredReplies();
        const back = returnPath(pre);
        if (!signedIn(req) && config.guest.enabled) return page(req, res, {
            title: 'Open a ticket', styles: ['kit.css'], css: ['css/site-picker.css'], scripts: ['site-picker.js'],
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Your tickets', href: '/tickets' }, { label: 'New' }],
            body: html`<h1>Open a ticket</h1>${signInPrompt('Sign in to keep the ticket in your OpenVibe account.', back)}
${ticketForm({ values: pre, formId: guest.newFormId() })}
${ticketPromise(replies)}`,
        });
        if (!signedIn(req)) return page(req, res, {
            title: 'Open a ticket', crumbs: [{ label: 'Home', href: '/' }, { label: 'Your tickets', href: '/tickets' }, { label: 'New' }],
            // The action first on a phone (12-09, UI note #121: the reply-time callouts pushed Sign in under the bottom bar).
            body: html`<h1>Open a ticket</h1>${signInPrompt('A ticket belongs to your OpenVibe account, so you can see and answer it later.', back)}${ticketPromise(replies)}`,
        }, 401);
        page(req, res, {
            title: 'Open a ticket', styles: ['kit.css'], css: ['css/site-picker.css'], scripts: ['site-picker.js'],
            description: 'Tell OpenVibe support what happened; the ticket stays one conversation.',
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Your tickets', href: '/tickets' }, { label: 'New' }],
            // The form on the first screen; how fast replies come follows it (UI note #121).
            body: html`<h1>Open a ticket</h1>
${pre.topic === 'chat-removal' ? html`<p class="sc-lede">Ask OpenVibe staff to remove a message from the public chat archive. Give us the message link or quote and why it should come down; for a relayed name, tell us how you can prove it is yours. Every request is reviewed by a person. Private chat, DMs and messages already removed never appear in the archive.</p>` : html`<p class="sc-lede">One conversation with the people who run OpenVibe. You will see it under <a href="/tickets">your tickets</a> and can reply there.</p>`}
${ticketForm({ values: pre })}
${ticketPromise(replies)}`,
        });
    });

    const mustSignIn = (back) => (req, res, next) => (signedIn(req) ? next()
        : page(req, res, { title: 'Sign in', crumbs: [{ label: 'Home', href: '/' }, { label: 'Sign in' }], body: html`<h1>Sign in first</h1>${signInPrompt('A ticket belongs to an account, so you can see and answer it later.', back)}` }, 401));

    r.post('/tickets', mustSignIn('/tickets/new'), budgeted('help.ticket.create'), async (req, res) => {
        if (!sameSite(req, res, '/tickets/new')) return;
        const b = req.body || {};
        const check = tickets.validateNew({ site: b.site, subject: b.subject, message: b.message, pageUrl: b.page_url }, { sites: new Set(catalog.sites.map((x) => x.id)) });
        const safe = check.ok ? safety.validate({ reason: b.safety_reason, site: check.fields.site }, config.safetyReports) : check;
        if (!safe.ok) return page(req, res, {
            title: 'Open a ticket', styles: ['kit.css'], css: ['css/site-picker.css'], scripts: ['site-picker.js'], crumbs: [{ label: 'Home', href: '/' }, { label: 'Your tickets', href: '/tickets' }, { label: 'New' }],
            body: html`<h1>Open a ticket</h1>${ticketForm({ values: { site: b.site, subject: b.subject, message: b.message, pageUrl: b.page_url, safetyReason: b.safety_reason }, problem: safe.detail })}`,
        }, 422);
        const row = await store.create(s, {
            requester: requesterOf(req), site: check.fields.site, subject: check.fields.subject,
            // Text only: this service never fetches a URL a caller sent.
            pageUrl: check.fields.pageUrl, body: check.fields.message, safetyReason: safe.reason,
        });
        // Saved first, so the report can name the ticket staff answer in; the ticket page then says what happened.
        // A repeat (a double click or a resent form) is the ticket already saved, and its report already went once.
        if (safe.reason && !row.repeat) {
            await ctx.safety.send(s, row, {
                reason: safe.reason, body: check.fields.message,
                as: (fn) => ctx.sso.asViewer(req, res, fn),
                who: () => (signedIn(req) ? requesterOf(req) : null),
            });
        }
        return res.redirect(303, `/tickets/${row.id}`);
    });

    // ── A ticket without an account (server/tickets/guest.js) ─
    // The link /t/<key> swaps its key for a cookie and redirects, so the page itself (its address, the navbar's
    // history, anything that reads location) only ever carries the ticket id. Opening an existing link does not
    // depend on the switch, so turning it off strands nobody; only a new ticket does.
    const GUEST_COOKIE = 'help_guest';
    const guestCookie = { path: '/guest', httpOnly: true, sameSite: 'lax', secure: config.cookies.secure };
    const guestKeyOf = (req) => (req.cookies && req.cookies[GUEST_COOKIE]) || '';
    const guestHeaders = (res) => res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const noGuestTicket = (req, res, status = 404) => page(req, res, {
        title: 'No such ticket', crumbs: [{ label: 'Home', href: '/' }, { label: 'Not found' }],
        body: html`<h1>This link opens no ticket</h1><p class="muted">It may be mistyped or cut short, or the person who has it turned it off. <a href="/tickets/new">Open a ticket</a>.</p>`,
    }, status);

    r.post('/tickets/guest', budgeted('help.ticket.guest'), async (req, res) => {
        guestHeaders(res);
        if (!config.guest.enabled) return noGuestTicket(req, res);
        if (!sameSite(req, res, '/tickets/new')) return undefined;
        const b = req.body || {};
        const values = { site: b.site, subject: b.subject, message: b.message, pageUrl: b.page_url, contact: b.contact };
        const again = (problem, status = 422) => page(req, res, {
            title: 'Open a ticket', styles: ['kit.css'], css: ['css/site-picker.css'], scripts: ['site-picker.js'], crumbs: [{ label: 'Home', href: '/' }, { label: 'New' }],
            body: html`<h1>Open a ticket</h1>${ticketForm({ values, problem, formId: guest.isFormId(b.form) ? b.form : guest.newFormId() })}`,
        }, status);
        if (!guest.isFormId(b.form)) return again('This form is out of date. Check it and send it again.');
        const check = tickets.validateNew(values, { sites: new Set(catalog.sites.map((x) => x.id)) });
        if (!check.ok) return again(check.detail);
        const contact = guest.cleanContact(b.contact);
        if (!contact.ok) return again(contact.detail);
        const out = await guest.create(s, { form: b.form, ...check.fields, body: check.fields.message, contact: contact.contact,
            perHour: config.guest.perHour, trap: b.company, secret: config.oauth.clientSecret || undefined });
        if (out.status === 'full') return page(req, res, {
            title: 'Too many requests', body: html`<h1>Too many tickets without an account just now</h1>${notice('Nothing was saved. Try again in an hour, or sign in and send it from your account.', 'warn')}`,
        }, 429);
        if (out.status === 'sent') return page(req, res, {
            title: 'Already sent', body: html`<h1>This ticket was already sent</h1><p class="muted">Its private link was shown when you sent it, and is not shown twice. Open it from where you kept it.</p>`,
        });
        res.cookie(GUEST_COOKIE, out.key, { ...guestCookie, maxAge: 30 * 24 * 60 * 60 * 1000 });
        const link = `${base()}/t/${out.key}`;
        return page(req, res, {
            title: 'Ticket sent', crumbs: [{ label: 'Home', href: '/' }, { label: 'Ticket sent' }],
            body: html`<h1>Ticket sent</h1>
${notice(html`<strong>Keep this link now: it is shown only this once.</strong> Anyone who has it can read this ticket.`, 'warn')}
<p class="card"><code class="guest-link">${link}</code></p>
<p><a class="sc-btn sc-primary" href="/guest/${out.row.id}">Open your ticket</a></p>
<p class="small muted">${tickets.REPLY_WHERE.replace('under Your tickets', 'at this link')}</p>`,
        }, 201);
    });

    // /t/<key> only ever redirects. A page rendered there would have the key (or, for a link mistyped by one
    // character, all but one character of it) in location, and the navbar's Sign in and its silent sign-in send
    // location to /auth/login?next=…, which the access log keeps. A refusal and a link that opens nothing are pages
    // at their own keyless addresses.
    r.get('/guest/busy', (req, res) => {
        guestHeaders(res);
        const after = Math.min(3600, Math.max(1, Number.parseInt(req.query.after, 10) || 60));
        res.set('Retry-After', String(after));
        return page(req, res, {
            title: 'Too many requests', crumbs: [{ label: 'Home', href: '/' }, { label: 'Too many requests' }],
            body: html`<h1>Too many links opened just now</h1>${notice('This address opened more ticket links than it may for now. Wait a little, then open your link again: it still works.', 'warn')}`,
        }, 429);
    });
    r.get('/guest/none', (req, res) => { guestHeaders(res); return noGuestTicket(req, res); });

    r.get('/t/:key', (req, res, next) => { guestHeaders(res); next(); }, budgeted('help.guest.link', { away: '/guest/busy' }), async (req, res) => {
        const row = await guest.open(s, req.params.key);
        if (!row) return res.redirect(303, '/guest/none');
        res.cookie(GUEST_COOKIE, req.params.key, { ...guestCookie, maxAge: 30 * 24 * 60 * 60 * 1000 });
        return res.redirect(303, `/guest/${row.id}`);
    });
    // A link with more after the key (/t/<key>/…) would reach the 404 page at its own address: it opens nothing too.
    r.get(/^\/t(\/|$)/, (req, res) => { guestHeaders(res); return res.redirect(303, '/guest/none'); });

    /** The ticket this browser's link opens, only when it is the one in the address; else null. */
    const guestTicket = async (req) => {
        const row = tickets.isTicketId(req.params.id) ? await guest.open(s, guestKeyOf(req)) : null;
        return row && row.id === req.params.id ? row : null;
    };

    r.get('/guest/:id', async (req, res) => {
        guestHeaders(res);
        const row = await guestTicket(req);
        if (!row) return noGuestTicket(req, res);
        const messages = await store.messages(s, row.id);
        return page(req, res, {
            title: row.subject, css: ['css/ticket.css'], crumbs: [{ label: 'Home', href: '/' }, { label: truncate(row.subject, 50) }],
            body: html`<h1>${row.subject}</h1>
<p>${ticketBadge(row.state)} <span class="muted small">${row.site || 'not about one site'} · opened ${time(row.created_at)} · without an account</span></p>
<ol class="conversation">${messages.map((m) => html`<li class="msg ${m.role}">
<p class="msg-meta small muted"><b>${m.role === 'staff' ? 'OpenVibe support' : 'You'}</b> · ${time(m.created_at)}</p>
${textBlock(m.body)}</li>`)}</ol>
<form class="card reply-form" method="post" action="/guest/${row.id}">
<label for="message">Reply</label>
<textarea id="message" name="message" rows="6" maxlength="${tickets.LIMITS.body}" required placeholder="Anything else we should know?"></textarea>
<p><button class="sc-btn sc-primary" type="submit">Send the reply</button></p>
</form>
<form class="card" method="post" action="/guest/${row.id}/stop">
<p class="small muted">${row.guest_contact ? html`You gave <code>${row.guest_contact}</code>. ` : ''}Stop the link and it opens nothing again, here or anywhere${row.guest_contact ? ', and the email is erased' : ''}. Staff keep the conversation.</p>
<p><button class="sc-btn" type="submit">Stop this link</button></p>
</form>`,
        });
    });

    r.post('/guest/:id', budgeted('help.ticket.message'), async (req, res) => {
        guestHeaders(res);
        if (!sameSite(req, res, '/tickets/new')) return undefined;
        const check = tickets.validateMessage(req.body || {});
        if (!check.ok) return (await guestTicket(req)) ? res.redirect(303, `/guest/${req.params.id}`) : noGuestTicket(req, res);
        const after = tickets.isTicketId(req.params.id) ? await guest.reply(s, guestKeyOf(req), req.params.id, check.fields.body) : null;
        if (!after) return noGuestTicket(req, res);
        return res.redirect(303, `/guest/${after.id}`);
    });

    r.post('/guest/:id/stop', async (req, res) => {
        guestHeaders(res);
        if (!sameSite(req, res, '/tickets/new')) return undefined;
        if (!(await guest.stop(s, guestKeyOf(req), req.params.id))) return noGuestTicket(req, res);
        res.clearCookie(GUEST_COOKIE, guestCookie);
        return page(req, res, {
            title: 'Link stopped', crumbs: [{ label: 'Home', href: '/' }, { label: 'Link stopped' }],
            body: html`<h1>The link is stopped</h1><p class="muted">It opens nothing now, and any email you gave is erased. Staff keep the conversation. <a href="/tickets/new">Open a new ticket</a>.</p>`,
        });
    });

    const canSee = (req, row) => Boolean(row) && (row.requester === requesterOf(req) || staffViewer(req));

    r.get('/tickets', async (req, res) => {
        const replies = await measuredReplies();
        if (!signedIn(req)) return page(req, res, {
            title: 'Your tickets', crumbs: [{ label: 'Home', href: '/' }, { label: 'Your tickets' }],
            body: html`<h1>Your tickets</h1>${ticketPromise(replies)}${signInPrompt('Your tickets belong to your OpenVibe account.', '/tickets')}`,
        }, 401);
        const out = await store.listForRequester(s, requesterOf(req), { limit: PAGE_LIMIT });
        return page(req, res, {
            title: 'Your tickets',
            description: 'The support tickets you opened, and where each conversation stands.',
            styles: ['kit.css'],
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Your tickets' }],
            body: html`<h1>Your tickets</h1>
${ticketPromise(replies)}
<p class="sc-lede">Everything you opened, newest first. A ticket stays one conversation — reply on its page and it carries on there.</p>
${staffViewer(req) ? notice(html`You are OpenVibe staff, so you can also <a href="/staff">read the whole support queue</a>.`, 'info') : ''}
<p><a class="sc-btn sc-primary" href="/tickets/new">Open a ticket</a></p>
${out.rows.length
                ? html`<ul class="ticket-list">${out.rows.map((t) => html`<li><a href="/tickets/${t.id}"><b>${t.subject}</b></a> ${ticketBadge(t.state)}
<span class="muted small">${t.site || 'not about one site'} · ${t.message_count} message${Number(t.message_count) === 1 ? '' : 's'} · updated ${time(t.updated_at)}</span></li>`)}</ul>`
                : raw(kit.empty({ icon: 'mail', title: 'No tickets yet', text: 'A ticket is one conversation with support. Open one if a site did not answer your question.', action: { href: '/tickets/new', label: 'Open a ticket', icon: 'plus' } }))}
${out.next ? html`<p><a href="/tickets?before=${out.next}">Older tickets</a></p>` : ''}`,
        });
    });

    const ticketPage = async (req, res, draft = '', draftError = '') => {
        const replies = await measuredReplies();
        if (!signedIn(req)) return page(req, res, {
            title: 'Your tickets', crumbs: [{ label: 'Home', href: '/' }, { label: 'Tickets', href: '/tickets' }, { label: 'Ticket' }],
            body: html`<h1>A ticket</h1>${ticketPromise(replies)}${signInPrompt('A ticket belongs to an OpenVibe account.', `/tickets/${encodeURIComponent(String(req.params.id).slice(0, 40))}`)}`,
        }, 401);
        const row = tickets.isTicketId(req.params.id) ? await store.get(s, req.params.id) : null;
        if (!canSee(req, row)) return page(req, res, {
            title: 'No such ticket', crumbs: [{ label: 'Home', href: '/' }, { label: 'Your tickets', href: '/tickets' }, { label: 'Not found' }],
            body: html`<h1>No such ticket</h1><p class="muted">There is no ticket here for you. <a href="/tickets">Your tickets</a>.</p>`,
        }, 404);
        const messages = await store.messages(s, row.id);
        const isMine = row.requester === requesterOf(req);
        const staff = staffViewer(req);
        const profile = staff && !guest.isGuest(row.requester) && ctx.alerts
            ? await ctx.alerts.person(row.requester.slice(5)).catch(() => null) : null;
        const identity = profile ? html`<img class="ticket-avatar" src="${profile.avatar_url || `https://openvibe.network/avatar/u/${profile.subject}?s=80`}" alt="">
<a href="${config.networkUrl}/@${encodeURIComponent(profile.username)}">${profile.name}</a>
<a class="small" href="${config.networkUrl}/admin#users?search=${encodeURIComponent(profile.username)}">In admin</a>`
            : guest.isGuest(row.requester) ? html`Anon <code>${row.requester.slice(6)}</code>` : 'Person';
        const link = tickets.pageLink(row.page_url);
        // Who wrote a message, read from where the viewer sits: "You" for your own, the staff by their side, and for
        // staff a stranger is "the person who opened it" (their subject id is on the page, not their name).
        const whoLabel = (m) => (m.role === 'staff' ? 'OpenVibe support'
            : (m.author === requesterOf(req) ? 'You' : (m.author === row.requester ? 'The person who opened it' : m.author)));
        page(req, res, {
            title: row.subject, css: ['css/ticket.css'],
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Your tickets', href: '/tickets' }, { label: truncate(row.subject, 50) }],
            body: html`<h1 class="ticket-title">${row.subject}</h1>
<p>${ticketBadge(row.state)} <span class="muted small">${row.site ? html`about <a href="/sites/${row.site}">${row.site}</a>` : 'not about one site'} · opened ${time(row.created_at)}${isMine ? '' : html` · by ${identity}`}</span></p>
${!isMine && row.guest_contact ? html`<p class="small muted">Email they gave: <code>${row.guest_contact}</code></p>` : ''}
${row.safety_reason ? notice(safety.describe(row), row.safety_report === 'sent' ? 'info' : 'warn') : ''}
${config.safetyReports.enabled && safety.canResend(row) ? (isMine
        ? html`<form class="safety-again" method="post" action="/tickets/${row.id}/safety"><button class="sc-btn" type="submit">Send it to the safety review again</button></form>`
        : html`<p class="small muted">Only the person who opened it can send it again, because the report goes in their name. You can ask them in a reply.</p>`) : ''}
${row.page_url ? html`<p class="small muted">Page they were on: ${link ? html`<a href="${link}" rel="noopener nofollow">${row.page_url}</a>` : row.page_url} <span title="stored as text, never fetched">(text only)</span></p>` : ''}
<ol class="conversation">${messages.map((m) => html`<li class="msg ${m.role}">
<p class="msg-meta small muted"><b>${whoLabel(m)}</b> · ${time(m.created_at)}</p>
${textBlock(m.body)}</li>`)}</ol>
<form class="card reply-form" method="post" action="/tickets/${row.id}">
<label for="message">${staffViewer(req) ? 'Reply as OpenVibe support' : 'Reply'}</label>
${draft ? notice('AI suggestion ready. Review and edit it before sending.', 'info') : ''}${draftError ? notice('The AI suggestion is unavailable right now. You can write the answer yourself.', 'warn') : ''}
<textarea id="message" name="message" rows="6" maxlength="${tickets.LIMITS.body}" required placeholder="${staffViewer(req) ? 'Answer the question, or ask for what you still need.' : 'Anything else we should know?'}">${draft}</textarea>
<p class="small muted">Plain text, up to ${tickets.LIMITS.body} characters. Everything here stays in this one ticket.</p>
<p>${staffViewer(req) ? html`<button class="sc-btn sc-primary" name="state" value="waiting" type="submit">Send and mark as waiting</button> <button class="sc-btn" name="state" value="solved" type="submit">Send and mark as solved</button>` : html`<button class="sc-btn sc-primary" type="submit">Send the reply</button>`}</p>
${staff ? html`<p><button class="sc-btn" type="submit" formnovalidate formaction="/tickets/${row.id}/suggest">Suggest an answer with AI</button></p>` : ''}
</form>
${staffViewer(req) ? html`<form class="state-form" method="post" action="/tickets/${row.id}/state" aria-label="Ticket state">
${tickets.STATES.map((st) => html`<button class="sc-btn" type="submit" name="state" value="${st}"${st === row.state ? raw(' aria-current="true"') : ''}>${STATE_TEXT[st]}</button>`)}
</form>${await s.db.maybe('SELECT probably_spam_at FROM help_tickets WHERE id = $1', [row.id]).then((r) => r?.probably_spam_at)
    ? html`<form method="post" action="/tickets/${row.id}/release"><button class="sc-btn" type="submit">Release from Probably spam</button></form>` : ''}` : ''}
${ticketPromise(replies)}`,
        });
    };
    r.get('/tickets/:id', (req, res) => ticketPage(req, res));

    r.post('/tickets/:id/suggest', async (req, res) => {
        if (!signedIn(req) || !staffViewer(req)) return res.sendStatus(403);
        if (!sameSite(req, res, '/staff')) return;
        const row = tickets.isTicketId(req.params.id) ? await store.get(s, req.params.id) : null;
        if (!row) return res.sendStatus(404);
        try {
            if (!ctx.alerts) throw new Error('AI draft unavailable');
            const messages = await store.messages(s, row.id);
            const profile = guest.isGuest(row.requester) ? null : await ctx.alerts.person(row.requester.slice(5)).catch(() => null);
            const articles = searchArticles(catalog, `${row.subject} ${messages.filter((m) => m.role === 'person').map((m) => m.body).join(' ')}`, { limit: 5 })
                .map((hit) => ({ question: hit.article.question, answer: hit.article.answer }));
            const draft = await ctx.alerts.suggest({ subject: row.subject, messages, articles, accountState: profile?.account_state || null });
            return ticketPage(req, res, draft);
        } catch {
            return ticketPage(req, res, '', 'unavailable');
        }
    });

    r.post('/tickets/:id', mustSignIn('/tickets'), budgeted('help.ticket.message'), async (req, res) => {
        if (!sameSite(req, res, '/tickets')) return;
        const row = tickets.isTicketId(req.params.id) ? await store.get(s, req.params.id) : null;
        if (!canSee(req, row)) return page(req, res, { title: 'No such ticket', body: html`<h1>No such ticket</h1><p class="muted"><a href="/tickets">Your tickets</a>.</p>` }, 404);
        const check = tickets.validateMessage(req.body || {});
        if (!check.ok) return res.redirect(303, `/tickets/${row.id}`);
        const staffWriter = staffViewer(req);
        const after = await store.addMessage(s, row.id, { author: requesterOf(req), role: staffWriter ? 'staff' : 'person', body: check.fields.body,
            state: staffWriter && ['waiting', 'solved'].includes(req.body?.state) ? req.body.state : null });
        // Deleted after it was read above (guest retention, spam expiry, an account's deletion): gone, not an error page.
        if (!after) return page(req, res, { title: 'No such ticket', body: html`<h1>No such ticket</h1><p class="muted">It no longer exists, so the reply was not saved. <a href="/tickets">Your tickets</a>.</p>` }, 404);
        return res.redirect(303, `/tickets/${row.id}`);
    });

    // The owner sends a not_sent or unconfirmed safety report again (server/tickets/safety.js resend): as themselves,
    // so staff, who can read the ticket, cannot send it in the person's name.
    r.post('/tickets/:id/safety', mustSignIn('/tickets'), budgeted('help.ticket.create'), async (req, res) => {
        if (!sameSite(req, res, '/tickets')) return;
        const row = tickets.isTicketId(req.params.id) ? await store.get(s, req.params.id) : null;
        if (!canSee(req, row)) return page(req, res, { title: 'No such ticket', body: html`<h1>No such ticket</h1><p class="muted"><a href="/tickets">Your tickets</a>.</p>` }, 404);
        if (row.requester !== requesterOf(req)) return page(req, res, {
            title: 'Only the person who opened it', body: html`<h1>Only the person who opened it</h1><p class="muted">A safety report goes in the name of the person who opened the ticket, so only they can send it again. <a href="/tickets/${row.id}">Back to the ticket</a>.</p>`,
        }, 403);
        if (config.safetyReports.enabled) {
            await ctx.safety.resend(s, row.id, {
                as: (fn) => ctx.sso.asViewer(req, res, fn),
                who: () => (signedIn(req) ? requesterOf(req) : null),
            });
        }
        return res.redirect(303, `/tickets/${row.id}`);
    });

    r.post('/tickets/:id/state', async (req, res) => {
        if (!signedIn(req) || !staffViewer(req)) return page(req, res, { title: 'Staff only', body: html`<h1>Staff only</h1><p class="muted">Setting a ticket's state is for OpenVibe staff.</p>` }, 403);
        if (!sameSite(req, res, '/staff')) return;
        const row = tickets.isTicketId(req.params.id) ? await store.get(s, req.params.id) : null;
        if (!row) return page(req, res, { title: 'No such ticket', body: html`<h1>No such ticket</h1><p class="muted"><a href="/staff">The support queue</a>.</p>` }, 404);
        const state = (req.body || {}).state;
        if (tickets.isState(state)) await store.setState(s, row.id, state);
        return res.redirect(303, `/tickets/${row.id}`);
    });

    r.post('/tickets/:id/release', async (req, res) => {
        if (!signedIn(req) || !staffViewer(req)) return res.sendStatus(403);
        if (!sameSite(req, res, '/staff?state=spam')) return;
        if (!tickets.isTicketId(req.params.id) || !(await store.release(s, req.params.id))) return page(req, res, {
            title: 'No such ticket', body: html`<h1>No such ticket</h1><p class="muted">It is not in the queue any more. <a href="/staff?state=spam">Probably spam</a>.</p>`,
        }, 404);
        return res.redirect(303, `/tickets/${req.params.id}`);
    });

    // ── The support queue (staff) ────────────────────────────
    r.get('/staff', async (req, res) => {
        if (!signedIn(req)) return page(req, res, {
            title: 'Support queue', crumbs: [{ label: 'Home', href: '/' }, { label: 'Support queue' }],
            body: html`<h1>The support queue</h1>${signInPrompt('The queue is for OpenVibe staff.', '/staff')}`,
        }, 401);
        if (!staffViewer(req)) return page(req, res, {
            title: 'Staff only', crumbs: [{ label: 'Home', href: '/' }, { label: 'Support queue' }],
            body: html`<h1>Staff only</h1><p class="muted">The support queue is for OpenVibe staff — a Network role of <code>admin</code> or <code>global_mod</code>. Yours is <code>${truncate(req.viewer.role || 'user', 32)}</code>. <a href="/tickets">Your own tickets</a>.</p>`,
        }, 403);
        const state = tickets.isState(req.query.state) || ['all', 'spam'].includes(req.query.state) ? String(req.query.state) : 'open';
        const site = catalog.byId.has(String(req.query.site)) ? String(req.query.site) : null;
        const out = await store.listForStaff(s, { site, state, before: req.query.before || null, limit: PAGE_LIMIT });
        const counts = await store.staffCounts(s);
        return page(req, res, {
            title: 'Support queue',
            description: 'Every OpenVibe support ticket, filtered by site and state.',
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Support queue' }],
            body: html`<h1>The support queue</h1>
<p class="sc-lede">${counts.needs_reply} waiting for a staff answer${counts.oldest_waiting_at ? html`; oldest since ${time(counts.oldest_waiting_at)}` : ''}. Oldest first. ${counts.open} open, ${counts.waiting} waiting on the person, ${counts.solved} solved.</p>
<form class="card filters" method="get" action="/staff">
<div class="field"><label for="state">State</label><select id="state" name="state">
${[...tickets.STATES, 'spam', 'all'].map((st) => html`<option value="${st}"${st === state ? raw(' selected') : ''}>${st === 'all' ? 'all' : st === 'spam' ? 'Probably spam' : STATE_TEXT[st]}</option>`)}
</select></div>
<div class="field"><label for="site">Site</label><select id="site" name="site"><option value="">any site</option>${catalog.sites.map((x) => html`<option value="${x.id}"${x.id === site ? raw(' selected') : ''}>${x.name}</option>`)}</select></div>
<p><button class="sc-btn sc-primary" type="submit">Filter</button> <a class="sc-btn" href="/staff">Clear</a></p>
</form>
${table(['Ticket', 'Who', 'Site', 'State', 'Messages', 'Waiting'], out.rows.map((t) => [
            html`<a href="/tickets/${t.id}">${truncate(t.subject, 70)}</a>${t.safety_reason ? html`<br><span class="small">${safety.brief(t)}</span>` : ''}`,
            guest.isGuest(t.requester) ? html`Anon <code>${t.requester.slice(6)}</code>` : 'Person',
            t.site ? html`<a href="/sites/${t.site}">${t.site}</a>` : '—',
            ticketBadge(t.state),
            String(t.message_count),
            t.state === 'open' ? html`${waitingFor(t.updated_at)} (since ${time(t.updated_at)})` : time(t.updated_at),
        ]), { empty: 'No tickets with that filter.' })}
${out.next ? html`<p><a href="/staff?state=${encodeURIComponent(state)}${site ? `&site=${encodeURIComponent(site)}` : ''}&before=${out.next}">Next tickets</a></p>` : ''}`,
        });
    });

    r.get('/docs', (req, res) => page(req, res, {
        index: true, cache: PUBLIC_CACHE, title: 'OpenVibe.Help API guide',
        body: html`<h1>OpenVibe.Help API guide</h1>
<p>Read the sites and answers published by OpenVibe.Help. The public reads below do not need a token.</p>
<h2>Find an answer</h2>
<ul><li><a href="/api/v1/sites"><code>GET /api/v1/sites</code></a> lists sites and catalog sources. Read <code>GET /api/v1/sites/{id}</code> for a single site.</li>
<li><a href="/api/v1/articles?q=live"><code>GET /api/v1/articles?q=live</code></a> searches the generated help answers. Omit <code>q</code> to list them; <code>limit</code> accepts up to 100 results.</li></ul>
<h2>Support tickets</h2>
<p>Tickets are private. <code>GET /api/v1/tickets</code> lists your tickets with your own Network session or a person's Network bearer token. Apps and service tokens are not accepted for ticket operations. Other people cannot read your ticket, except support staff.</p>
<p>${tickets.REPLY_WHERE} An app reads them with <code>GET /api/v1/tickets/{id}</code>, which returns the ticket and its messages.</p>
<p>See the <a href="/openapi.json">OpenAPI document</a> for the mounted endpoints and error responses, and <a href="/.well-known/agent.json">agent discovery</a> for the site links.</p>`,
    }));

    // ── Report abuse (plan 111) ──────────────────────────────
    // The addresses are openvibe-shared/legal's, the same ones every site's /contact and /dmca give. The moderation
    // rules are OpenVibe.Connect's own /rules page, at the origin its Contracts manifest names. The DMCA registration
    // and the Public Suffix List line show only when config.abuse has them (set by the owner once filed; off by
    // default). There is no coverage line: nothing checks each domain live yet, so the page does not claim any.
    r.get('/abuse', (req, res) => {
        const { dmcaRegistration, pslEntry } = config.abuse || {};
        const connect = catalog.sites.find((x) => x.service === 'connect');
        const mail = (a) => html`<a href="mailto:${a}">${a}</a>`;
        page(req, res, {
            index: true, cache: PUBLIC_CACHE, title: 'Report abuse on OpenVibe',
            description: 'Where to report abuse or a copyright problem on any OpenVibe site, and the rules reports are judged by.',
            crumbs: [{ label: 'Home', href: '/' }, { label: 'Report abuse' }],
            body: html`<h1>Report abuse</h1>
<p class="sc-lede">How to tell us about abuse or a copyright problem on any OpenVibe site, and the rules we judge it by.</p>
<section class="sc-sec" aria-labelledby="h-report"><h2 id="h-report">Report something</h2>
<p>Use the report button on the thing itself where there is one. Or write to ${mail(legal.CONTACT_EMAIL)}: say what is wrong and give its exact address (URL).</p>
<p>Anything that sexually abuses a child is removed at once and reported to the authorities.</p></section>
<section class="sc-sec" aria-labelledby="h-copyright"><h2 id="h-copyright">Copyright</h2>
<p>Send copyright notices to ${mail(legal.CONTACT)}. What a notice needs is on the <a href="/dmca">DMCA page</a>.</p>
${dmcaRegistration ? html`<p>Our DMCA agent is registered with the U.S. Copyright Office as <strong>${dmcaRegistration}</strong>. <a href="https://dmca.copyright.gov/osp/" rel="noopener">Look it up in the agent directory</a>.</p>` : ''}</section>
<section class="sc-sec" aria-labelledby="h-rules"><h2 id="h-rules">The rules</h2>
<p>What is not allowed and what happens after a report: the <a href="/terms">Terms of Service</a>${connect ? html`, and for shared apps the <a href="${connect.url}/rules" rel="noopener">OpenVibe.Connect rules</a>` : ''}.</p>
${pslEntry ? html`<p><code>${pslEntry}</code> is on the <a href="https://publicsuffix.org/" rel="noopener">Public Suffix List</a>, so browsers treat each address under it as its own site: one cannot set cookies for the others.</p>` : ''}</section>`,
        });
    });

    // ── The update log ───────────────────────────────────────
    r.get('/updates', (req, res) => page(req, res, {
        index: true, cache: PUBLIC_CACHE,
        title: `What shipped on ${SITE_NAME}`,
        body: raw(frame.updatesBody({ service: 'help', siteName: SITE_NAME })
            + `<p class="small muted">Without JavaScript or for a plain dated log: <a href="https://openvibe.network/updates?site=help">Read What shipped on OpenVibe.Help on openvibe.network</a>.</p>`
            + `<script src="${ovServe.url('shipped.js')}" defer></script>`),
    }));

    // ── Discovery: robots.txt, sitemap.xml, llms.txt, llms-full.txt ──
    r.use(createDiscoveryRoutes(ctx));
    return r;
}

module.exports = { createPageRoutes };
