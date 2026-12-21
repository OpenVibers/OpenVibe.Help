'use strict';

const tickets = require('./tickets');

const MAX_RETURN_PATH = 4096;
const MAX_ENCODED_RETURN = 3800;
const BASE = 'https://openvibe.help';
const TICKET_PATH = '/tickets/new';
const ALIAS_PATH = '/help/new';

let catalogSites = null;
function knownSites() {
    if (!catalogSites) {
        try {
            catalogSites = new Set(require('../catalog').createCatalog({ now: () => 0 }).sites.map((x) => x.id));
        } catch {
            catalogSites = new Set();
        }
    }
    return catalogSites;
}
const hasSite = (site, sites) => (sites && typeof sites.has === 'function' ? sites.has(site) : knownSites().has(site));

/** A catalog site id as the form accepts it: lower case, no www., known to the catalog. */
function cleanSite(value, { sites = null } = {}) {
    if (typeof value !== 'string') return '';
    const site = tickets.cleanText(value, tickets.LIMITS.site + 1).toLowerCase().replace(/^www\./, '');
    return site && site.length <= tickets.LIMITS.site && hasSite(site, sites) ? site : '';
}

/** A page URL as the form accepts it: plain text, an absolute http(s) address, at most 500 characters. */
function cleanPage(value) {
    if (typeof value !== 'string') return '';
    const pageText = tickets.cleanText(value, tickets.LIMITS.pageUrl + 1);
    return pageText.length <= tickets.LIMITS.pageUrl && tickets.pageLink(pageText) ? pageText : '';
}

/** The one accepted ticket topic. */
function cleanTopic(value) {
    if (typeof value !== 'string') return '';
    return value.toLowerCase() === 'chat-removal' ? 'chat-removal' : '';
}

/** Validate site, page and topic separately: one bad field never drops the others. */
function validateTicketPrefill(input = {}, opts = {}) {
    const src = input && typeof input === 'object' ? input : {};
    const page = src.page !== undefined ? src.page : src.pageUrl;
    return {
        site: cleanSite(src.site, opts),
        page: cleanPage(page),
        topic: cleanTopic(src.topic),
    };
}

function ticketPrefillToken({ site = '', page = '', pageUrl, topic = '' } = {}) {
    const p = page !== undefined && page !== '' ? page : (pageUrl !== undefined ? pageUrl : '');
    return Buffer.from(JSON.stringify({ v: 1, s: String(site || ''), p: String(p || ''), t: String(topic || '') })).toString('base64url');
}

/**
 * Decode a compact prefill token field by field. A token that has one bad or missing field still returns the
 * fields that are strings, so the caller can keep the valid ones.
 */
function decodeTicketPrefill(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    try {
        const data = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
        if (!data || typeof data !== 'object' || Array.isArray(data) || data.v !== 1) return null;
        return {
            site: typeof data.s === 'string' ? data.s : '',
            page: typeof data.p === 'string' ? data.p : '',
            topic: typeof data.t === 'string' ? data.t : '',
        };
    } catch {
        return null;
    }
}

/** The validated prefill in a query object (or URLSearchParams): a compact token first, else the plain fields. */
function ticketPrefillFromQuery(q = {}, opts = {}) {
    const source = q && typeof q === 'object' ? q : {};
    const get = (key) => {
        if (!(source instanceof URLSearchParams)) return source[key];
        const values = source.getAll(key);
        // Repeated and bracketed parameters are ambiguous, even when a plain value is also present.
        // Reject only that field; other fields in the same URL can still prefill the form.
        if (values.length !== 1) return undefined;
        for (const name of source.keys()) {
            if (name.startsWith(key + '[')) return undefined;
        }
        return values[0];
    };
    const raw = { prefill: get('prefill'), site: get('site'), page: get('page'), topic: get('topic') };
    const token = decodeTicketPrefill(raw.prefill);
    const src = token || raw;
    return validateTicketPrefill(src, opts);
}

/** Canonical query string for an already-validated prefill: site, page, topic, each only when present. */
function ticketQuery(pre = {}) {
    const src = pre && typeof pre === 'object' ? pre : {};
    const page = src.page !== undefined && src.page !== null && src.page !== '' ? src.page : (src.pageUrl || '');
    const q = new URLSearchParams();
    if (src.site) q.set('site', String(src.site));
    if (page) q.set('page', String(page));
    if (src.topic) q.set('topic', String(src.topic));
    const text = q.toString();
    return text ? `?${text}` : '';
}

/** The accepted ticket routes: canonical /tickets/new and the /help/new alias, any case, optional one trailing slash. */
function ticketRoute(path) {
    if (typeof path !== 'string' || !path) return null;
    let u = null;
    try { u = new URL(path, BASE); } catch { return null; }
    if (u.origin !== BASE) return null;
    const noSlash = u.pathname.length > 1 && u.pathname.endsWith('/') ? u.pathname.slice(0, -1) : u.pathname;
    const lower = noSlash.toLowerCase();
    if (lower !== TICKET_PATH && lower !== ALIAS_PATH) return null;
    return { url: u, canonical: TICKET_PATH };
}

function isTicketPath(path) {
    return Boolean(ticketRoute(path));
}

function ticketPrefillFromPath(path, opts = {}) {
    const route = ticketRoute(path);
    return ticketPrefillFromQuery(route?.url.searchParams, opts);
}

/**
 * The return path used for sign-in and sign-out. Non-ticket pages stay exactly as they are while they fit. Accepted
 * ticket URLs are normalized to /tickets/new (case and the /help/new alias included), their site/page/topic are
 * validated separately, and only the valid fields are carried — uncompacted while that URL fits, otherwise as the
 * compact prefill token.
 */
function compactTicketPath(path, opts = {}) {
    if (typeof path !== 'string' || !path) return '/';
    let u = null;
    try { u = new URL(path, BASE); } catch { return '/'; }
    if (u.origin !== BASE) return '/';
    const route = ticketRoute(path);
    if (!route) {
        if (path.length <= MAX_RETURN_PATH && encodeURIComponent(path).length <= MAX_ENCODED_RETURN) return path;
        return '/';
    }
    const pre = ticketPrefillFromQuery(route.url.searchParams, opts);
    const classic = `${route.canonical}${ticketQuery(pre)}`;
    if (!pre.site && !pre.page && !pre.topic) return route.canonical;
    if (classic.length <= MAX_RETURN_PATH && encodeURIComponent(classic).length <= MAX_ENCODED_RETURN) return classic;
    return `${route.canonical}?prefill=${ticketPrefillToken(pre)}`;
}

module.exports = {
    compactTicketPath,
    ticketPrefillToken,
    decodeTicketPrefill,
    ticketPrefillFromPath,
    validateTicketPrefill,
    ticketQuery,
    ticketRoute,
    isTicketPath,
    cleanSite,
    cleanPage,
    cleanTopic,
    MAX_RETURN_PATH,
    MAX_ENCODED_RETURN,
};
