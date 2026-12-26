'use strict';

/**
 * Page shell. Every page is server-rendered through openvibe-shared/shell and is complete without JavaScript:
 *   - <head>: title, description, canonical, robots (pages are noindex unless they say otherwise), Open Graph/Twitter,
 *     JSON-LD (openvibe-shared/seo), plus this service's extras: the shared app icon, the stylesheet, a page's own
 *     extra stylesheets (`css`, paths under public/), the boost marker
 *   - the OpenVibe Frame: theme-loader, web-runtime, navbar and footer scripts (the shell boots the
 *     navbar; the footer is initialised below), a <noscript> navigation bar and the server-rendered footer
 *   - the product's own script only where a page offers an in-browser convenience
 */
const crypto = require('crypto');
const ovServe = require('openvibe-shared/serve');
const fs = require('fs');
const path = require('path');
const appIcon = require('openvibe-shared/app-icon');
const seo = require('openvibe-shared/seo');
const frame = require('openvibe-shared/frame');
const { foldBlock } = require('./short');
const shell = require('openvibe-shared/shell');
const cache = require('openvibe-shared/cache-policy');
const { html, raw, esc } = require('./html');
const { TWIN_PATH_RE } = require('../agent-pages');

const NETWORK_URL = 'https://openvibe.network';
const SITE_NAME = 'OpenVibe.Help';
const TAGLINE = 'Answers, support and a way to reach people.';
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
// The product's own places: the main ones carry an icon (phones get them as the bottom tab bar), the rest fold into
// the navbar's More (Shared 4.22). Search is the navbar's magnifier and What shipped is the footer's.
const NAV = [
    { label: 'Answers', href: '/sites', icon: 'fa-circle-info' },
    { label: 'Your tickets', href: '/tickets', icon: 'fa-ticket' },
];

const hashes = new Map();
function assetVersion(rel) {
    if (hashes.has(rel)) return hashes.get(rel);
    let v = 'dev';
    try { v = crypto.createHash('sha256').update(fs.readFileSync(path.join(PUBLIC_DIR, rel))).digest('hex').slice(0, 10); } catch { /* missing asset */ }
    hashes.set(rel, v);
    return v;
}
const asset = (rel) => `/${rel}?v=${assetVersion(rel)}`;
const { compactTicketPath, isTicketPath } = require('../tickets/return-path');

// The deployed release (app.js sets it from openvibe-shared/release): openvibe-shared/boost swaps a page in place only
// between pages of the same release, and does a normal load across a deploy.
let RELEASE = 'dev';
function setRelease(id) { if (id) RELEASE = String(id); }

/**
 * o: title, description, body (html), viewer, config, path, index (default false), scripts [rel],
 *    crumbs [{ label, href }], jsonLd [nodes] (serialised by openvibe-shared/seo), styles [openvibe-shared stylesheet names]
 */
function renderPage(o) {
    const viewer = o.viewer || { kind: 'anonymous' };
    const signedIn = viewer.kind === 'user';
    const pathNow = o.path || '/';
    const compactPath = compactTicketPath(pathNow);
    // A ticket form's return path is baked (validated/normalized, or the compact prefill token) instead of using the
    // navbar's {path} template: a long query would otherwise not fit the OAuth next cookie, and /help/new, uppercase
    // and trailing-slash routes must come back to the canonical /tickets/new with the same valid prefill.
    const fixedReturn = compactPath !== pathNow || isTicketPath(pathNow) || isTicketPath(compactPath);
    const loginNext = encodeURIComponent(compactPath);
    const silentNext = `next=${loginNext}`;
    const navReturn = fixedReturn
        ? {
            loginUrl: `/auth/login?${silentNext}`,
            logoutUrl: `/auth/logout?${silentNext}`,
            silentLogin: `${o.config.baseUrl}/auth/login?silent=1&${silentNext}`,
        }
        : {
            loginUrl: '/auth/login?next={path}',
            logoutUrl: '/auth/logout?next={path}',
            silentLogin: `${o.config.baseUrl}/auth/login?silent=1&next={url}`,
        };
    const canonical = `${o.config.baseUrl}${pathNow.split('?')[0]}`;
    // A public page names its Markdown twin (openvibe-shared/agent-layer); a signed-in page and a 404 do not.
    const hasTwin = TWIN_PATH_RE.test(canonical.slice(String(o.config.baseUrl).length)) && o.status !== 404;
    const nav = {
        service: 'help',
        apiBase: NETWORK_URL,
        links: NAV.map((l) => ({ label: l.label, href: l.href, ...(l.icon ? { icon: l.icon } : {}), ...(l.more ? { more: true } : {}), active: pathNow === l.href || pathNow.startsWith(`${l.href}/`) })),
        appBar: [{ label: 'Home', href: '/', icon: 'fa-house' }, { label: 'Answers', href: '/sites', icon: 'fa-circle-info' }, { label: 'Search', href: '/search', icon: 'fa-magnifying-glass' }, { label: 'Tickets', href: '/tickets', icon: 'fa-ticket' }],   // phones: the bottom tab bar (Shared 4.20)
        search: { page: '/search', label: 'OpenVibe.Help' },   // the navbar's magnifier: this site first, then this page (Shared 4.21)
        history: { type: 'page', title: o.title || SITE_NAME },
        ...navReturn,
        sessionUrl: '/auth/me',
        tokenUrl: '/auth/navbar-token',
        notificationsRealtime: true,             // the bell hears new notifications over OpenVibe.Events (Shared 1.22.0)
    };
    const footer = { service: 'help', variant: 'full', mount: '#ov-footer', brandName: SITE_NAME, updates: '/updates' };
    // Boost copies #main attributes before its load event (including history navigation). Shared already
    // starts navbar and footer on the initial document; only the three return URLs need to travel.
    const navReturnAttr = esc(JSON.stringify(navReturn).replace(/</g, '\\u003c'));
    const account = signedIn
        ? html`Signed in as <strong>${viewer.displayName || viewer.username || 'you'}</strong> · <a href="/auth/logout?next=${loginNext}">Sign out</a>`
        : html`<a href="/auth/login?next=${loginNext}">Sign in with OpenVibe</a>`;
    const crumbs = (o.crumbs || []).length
        ? html`<nav class="crumbs" aria-label="Breadcrumbs">${o.crumbs.map((c, i) => html`${i ? ' / ' : ''}${c.href ? html`<a href="${c.href}">${c.label}</a>` : c.label}`)}</nav>`
        : '';
    const scripts = (o.scripts || []).map((rel) => html`<script src="${asset(rel)}" defer></script>`);
    // Public pages count in OpenVibe.Media's view store through openvibe-shared/ov-views (4.532.0): the page only says
    // what it shows with data-ov-view-open="help:kind:id" on <main>, and Shared opens it once, also after a Boost move,
    // and stops it when the page is left. A page without o.view (tickets, staff, a 404) says nothing and is not counted.
    const viewRef = o.view && typeof o.view === 'object' && o.view.kind && o.view.id
        ? `help:${String(o.view.kind)}:${String(o.view.id)}`
        : '';
    // A crawler that runs scripts (Googlebot) is one the navbar hands every sibling script as an empty one (Shared
    // navbar.js siblingV, window.__ovCrawler), ov-views.js too, so its page open never reached Media, though Media
    // counts bot opens in the public number and Help's own sender used to report them. On a page that opens an item,
    // Help loads the pinned ov-views.js itself for that visitor only, once, and never beside a real copy.
    const crawlerViews = viewRef ? `
  const views = () => {
    if (window.__ovCrawler !== true || window.OpenVibeViews || document.getElementById('help-views-loader') || !document.querySelector('main [data-ov-view-open], main[data-ov-view-open]')) return;
    const nav = document.getElementById('ov-views-loader');
    if (nav && !/^data:/.test(nav.getAttribute('src') || '')) return;
    const s = document.createElement('script');
    s.id = 'help-views-loader'; s.async = true; s.src = ${JSON.stringify(ovServe.url('ov-views.js')).replace(/</g, '\\u003c')};
    document.head.appendChild(s);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', views); else views();
  document.addEventListener('ov:boost:load', views);` : '';
    return shell.page({
        name: SITE_NAME,
        lang: 'en',
        title: o.title || `${SITE_NAME}: ${TAGLINE}`,
        titleSuffix: o.title ? ` · ${SITE_NAME}` : '',
        siteName: SITE_NAME,
        description: o.description || `${SITE_NAME} — ${TAGLINE}`,
        canonical,
        agentLayer: hasTwin,
        llms: '/llms.txt',
        robots: o.index ? 'index, follow' : 'noindex, nofollow',
        jsonLd: (o.jsonLd || []).filter(Boolean),
        home: '/',
        navLinks: NAV,
        navbar: nav,
        footer,
        head: `<meta name="referrer" content="${o.noReferrer ? 'no-referrer' : 'strict-origin-when-cross-origin'}">
${appIcon.headTags({ site: 'help' })}
${seo.feedLinkTags({ rss: '/feed.xml', atom: '/feed.atom', json: '/feed.json', title: 'OpenVibe.Help — answers' })}
<link rel="stylesheet" href="${asset('css/app.css')}">
${(o.css || []).map((rel) => `<link rel="stylesheet" href="${asset(rel)}">`).join('\n')}
<!-- The shared showcase stylesheet on every page, not only the home: inner pages use its buttons (sc-btn), and without it a sign-in button drew as a bare link (phone sweep, 2026-11-01). It is scoped to its own sc- classes. -->
${[...new Set(['showcase.css', ...(o.styles || [])])].map((name) => `<link rel="stylesheet" href="${esc(ovServe.url(name))}">`).join('\n')}
${(o.inlineStyles || []).map((css) => `<style>${css}</style>`).join('\n')}
${render(scripts)}
<meta name="ov-boost" content="help@${esc(RELEASE)}">
<script src="${ovServe.url('boost.js')}" data-main="#main" defer></script>`,
        body: `<a class="skip" href="#main">Skip to content</a>
<div id="navbar-mount"></div>
<noscript><div class="account-bar" role="navigation" aria-label="Account">${render(account)}</div></noscript>
<main id="main" class="page"${viewRef ? ` data-ov-view-open="${esc(viewRef)}"` : ''} data-ov-nav-return="${navReturnAttr}">
${render(crumbs)}
${render(o.body)}
${o.path === '/' ? foldBlock({ id: 'shipped', head: `<h2 id="h-shipped">Recently shipped on ${SITE_NAME}</h2>`, html: frame.shipped({ service: 'help', title: `Recently shipped on ${SITE_NAME}` }) }) : ''}
</main>
<script>
(() => {
  const read = () => document.getElementById('main')?.dataset.ovNavReturn;
  let applied = read();
  const sync = () => {
    const next = read();
    if (!next || next === applied || !window.OpenVibeNavbar) return;
    window.OpenVibeNavbar.init(JSON.parse(next));
    applied = next;
  };
  document.addEventListener('ov:boost:load', sync);
  window.addEventListener('pageshow', sync);${crawlerViews}
})();
</script>`,
    });
}

function render(v) { return require('./html').render(v); }

/** Send a page; a page rendered for a signed-in person is private and never cached. */
function send(res, status, o) {
    // A page rendered for a signed-in person names them in the account bar: never shared caches.
    const personal = o.viewer && o.viewer.kind === 'user';
    if (!res.get('Cache-Control')) res.set('Cache-Control', !personal && o.cache ? o.cache : cache.htmlHeaders({ private: true }));
    res.set('Vary', 'Cookie');
    res.status(status).type('html').send(renderPage({ ...o, status }));
}

module.exports = { renderPage, send, asset, assetVersion, setRelease, SITE_NAME, NETWORK_URL, NAV, raw, html };
