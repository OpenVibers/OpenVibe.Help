'use strict';

/**
 * OpenVibe.Help configuration. Every value comes from the environment (production: /etc/openvibe/help.env, see
 * .env.example). Only environment variable NAMES appear in code and docs; secrets are never logged.
 *
 * load(env) is pure so tests can build a config without touching process.env.
 */
require('dotenv').config();
const trim = (s) => String(s || '').replace(/\/+$/, '');
const int = (v, def) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : def);
/** The value, trimmed, when it has exactly this shape; otherwise '' (off). */
const shaped = (v, re) => { const x = String(v == null ? '' : v).trim(); return re.test(x) ? x : ''; };
/** A whole number of days from 1 to 3650 (ten years); anything else, unset included, is 0 (off). */
const days = (v) => { const x = String(v == null ? '' : v).trim(); const n = /^\d{1,4}$/.test(x) ? Number(x) : 0; return n >= 1 && n <= 3650 ? n : 0; };

function load(env = process.env) {
    const nodeEnv = env.NODE_ENV || 'development';
    const isProduction = nodeEnv === 'production';
    const port = int(env.PORT, 5020);
    const baseUrl = trim(env.BASE_URL || (isProduction ? 'https://openvibe.help' : `http://localhost:${port}`));
    const networkUrl = trim(env.OV_NETWORK_URL || 'https://openvibe.network');

    return {
        service: 'help',
        port,
        host: env.HOST || '127.0.0.1',
        nodeEnv,
        isProduction,
        baseUrl,
        trustProxy: env.TRUST_PROXY != null ? Number(env.TRUST_PROXY) : 2,
        // IndexNow (openvibe-shared/indexnow): the key file is served at /<key>.txt and public pages are pinged to
        // search engines on boot when a key is configured (plan-seo-agents-1216: IndexNow on publish, 12-17).
        indexnow: { key: String(env.INDEXNOW_KEY || '').trim() },
        // Per-caller limits (server/http/caller-limits.js): the requests one caller (an app, a person, else an
        // address) may make per minute and per hour. The product's own routes add tighter budgets there.
        limits: {
            minute: Math.max(1, int(env.HELP_LIMITS_MINUTE, 120)),
            hour: Math.max(1, int(env.HELP_LIMITS_HOUR, 3000)),
        },

        // The public /abuse page (plan 111). Both are off until the owner has filed them and sets them here: the DMCA
        // agent's U.S. Copyright Office registration number (DMCA-<digits>) and the Public Suffix List entry for
        // OpenVibe's share domain (a domain name, e.g. openvibe.link). A value of any other shape stays off, so the
        // page never states a filing it cannot show the real number for.
        abuse: {
            dmcaRegistration: shaped(env.HELP_DMCA_REGISTRATION, /^DMCA-\d{4,12}$/),
            pslEntry: shaped(String(env.HELP_PSL_ENTRY || '').toLowerCase(), /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
        },

        // A ticket without an account (server/tickets/guest.js): off unless HELP_GUEST_TICKETS=on. When on, a signed-out
        // visitor may open a ticket and gets a private link to it; all guests together may open guestPerHour an hour.
        // How long they are kept (server/tickets/retention.js), counted from the ticket's last change: emailDays, then
        // the email given is erased; keepDays, then the ticket and its messages are deleted. 0 (unset) keeps them.
        guest: {
            enabled: ['on', 'true', '1'].includes(String(env.HELP_GUEST_TICKETS || '').trim().toLowerCase()),
            perHour: Math.max(1, int(env.HELP_GUEST_TICKETS_HOUR, 60)),
            keepDays: days(env.HELP_GUEST_KEEP_DAYS),
            emailDays: days(env.HELP_GUEST_EMAIL_DAYS),
        },

        // PostgreSQL (ADR-035): DATABASE_URL serves (PgBouncer), DATABASE_DIRECT_URL migrates (owner role). In
        // development without DATABASE_URL an embedded PGlite database in data/pglite is used (HELP_PGLITE_DIR
        // overrides the directory).
        db: { url: env.DATABASE_URL || '', directUrl: env.DATABASE_DIRECT_URL || '', pgliteDir: env.HELP_PGLITE_DIR || '' },
        valkey: { url: env.VALKEY_URL || '', prefix: env.VALKEY_PREFIX || 'ov:help:' },

        // OpenVibe.Search's public query API (GET /api/v1/search?q=&limit=), asked for the "From across OpenVibe"
        // half of /search. This is the only host /search ever calls: a person's query is a parameter, never a URL.
        // Answers are cached in this process for cacheMs; a failure degrades the page to the articles alone.
        search: {
            url: trim(env.HELP_SEARCH_URL || 'https://search.openvibe.network'),
            limit: Math.min(20, Math.max(1, int(env.HELP_SEARCH_LIMIT, 8))),
            timeoutMs: Math.max(200, int(env.HELP_SEARCH_TIMEOUT_MS, 2500)),
            cacheMs: Math.max(0, int(env.HELP_SEARCH_CACHE_MS, 5 * 60_000)),
        },

        // Safety reports (plan 110, server/tickets/safety.js): the form's "Is it about safety?" and the API's
        // safety_reason, sent on to Network's POST /api/v1/me/reports as a site report. Off unless HELP_SAFETY_REPORTS
        // is on; with it off the choice is not shown and a posted safety_reason is ignored.
        safetyReports: {
            enabled: /^(1|true|on|yes)$/i.test(String(env.HELP_SAFETY_REPORTS || '').trim()),
            timeoutMs: Math.max(500, int(env.HELP_SAFETY_REPORTS_TIMEOUT_MS, 5000)),
        },

        // OpenVibe.Network: SSO (OAuth2 authorization server with PKCE) and its JWKS. The status page is the network's
        // own public read of every service's readiness (https://openvibe.network/status); a site page links to it
        // instead of inventing a state of its own.
        networkUrl,
        networkInternalUrl: trim(env.OV_NETWORK_INTERNAL_URL || 'http://127.0.0.1:4000'),
        aiInternalUrl: trim(env.OV_AI_INTERNAL_URL || 'http://127.0.0.1:4700'),
        statusUrl: trim(env.HELP_STATUS_URL || `${networkUrl}/status`),
        networkIssuer: trim(env.OV_NETWORK_ISSUER || networkUrl),
        // The audience this service's app, agent and service tokens carry.
        audience: env.HELP_AUDIENCE || 'openvibe.help',
        oauth: {
            clientId: env.OV_OAUTH_CLIENT_ID || 'help',
            clientSecret: env.OV_OAUTH_CLIENT_SECRET || '',
            redirectUri: env.OV_OAUTH_REDIRECT_URI || `${baseUrl}/auth/callback`,
            scope: 'profile',
            sessionAudience: env.OV_SESSION_AUDIENCE || 'openvibe.network',
        },
        cookies: { secure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProduction },

        // OpenVibe.Events → this service (server/events-consumer.js). The secret signs a delivery (comma-separated
        // for rotation, 32+ characters each); unset turns POST /internal/events off (503). The url is where the
        // network.account.export_requested and network.account.deleted subscriptions are created at boot, off when
        // unset. Both topics are ADR-033: account export and deletion (server/identity/account-data.js).
        events: {
            secrets: String(env.HELP_EVENTS_SECRET || '').split(',').map((x) => x.trim()).filter(Boolean),
            url: trim(env.HELP_EVENTS_URL || env.EVENTS_URL || ''),
            endpoint: env.HELP_EVENTS_ENDPOINT || '',
        },
    };
}

module.exports = { load };
