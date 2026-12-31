'use strict';

/**
 * OpenVibe.Help — process entry. `node server/index.js`
 * Listens on PORT (5020) behind nginx (deploy/).
 */
const { createApp } = require('./app');
const { gracefulStop } = require('openvibe-sdk/service');
const { startTelemetryRetention } = require('openvibe-sdk/telemetry');

/**
 * The process stop (openvibe-sdk/service): the HTTP drain runs, then the JWKS refresher stops, the store closes and
 * the Events subscriptions stop. Exported so a test can inject `exit` and `signals: false`. `extra` is what the
 * product adds (the Events subscriptions); a test that passes none keeps the skeleton's order.
 */
function createLifecycle({ server, ctx, exit, signals, timers = [], extra = [] }) {
    return gracefulStop({
        name: 'OpenVibe.Help', server, deadlineExitCode: 0, exit, signals, deadlineMs: 10_000,
        close: [() => { for (const t of timers) clearInterval(t); }, () => ctx.keys.client.stop(), () => ctx.searchIndex.stop(), async () => { if (ctx.guestRetention) await ctx.guestRetention.stop(); }, async () => { clearInterval(ctx.telemetryTick); if (ctx.retention) await ctx.retention.stop(); if (ctx.telemetry) await ctx.telemetry.stop(); }, () => ctx.s.close(), ...extra],
    });
}

async function start() {
    const { app, ctx } = await createApp();
    const { config } = ctx;

    // Socket activation (2026-10-31): systemd's .socket unit holds the listener across restarts, so a deploy
    // queues requests in the kernel instead of answering 502. Without the socket unit, the usual listen.
    const socketActivated = process.env.LISTEN_FDS === '1' && Number(process.env.LISTEN_PID) === process.pid;
    const server = app.listen(...(socketActivated ? [{ fd: 3 }] : [config.port, config.host]), () => {
        console.log(`[OpenVibe.Help] ${config.nodeEnv} on http://${config.host}:${config.port} (public ${config.baseUrl}) (db ${ctx.s.db.store})`);
    });
    server.keepAliveTimeout = 65_000;
    // Every public page changed with this deploy's catalog, so tell IndexNow once (batched by Shared; disabled with no key).
    if (ctx.indexnow.enabled) {
        const urls = require('./http/discovery').indexNowUrls(config, ctx.catalog);
        ctx.indexnow.pingSoon(urls);
        console.log(`[OpenVibe.Help] IndexNow queued ${urls.length} public URLs`);
    } else console.log('[OpenVibe.Help] IndexNow disabled: no configured key');
    // telemetry_samples rows older than 14 days go: a minute after start, then daily (openvibe-sdk/telemetry).
    ctx.retention = startTelemetryRetention({ db: ctx.s.db, log: ctx.log || console, olderThanDays: 14 });
    // The request collector aggregates in memory and has no timer of its own (openvibe-sdk 0.46 createHttpTelemetry):
    // this tick writes each minute's samples; the stop clears it and flushes once more.
    ctx.telemetryTick = setInterval(() => { ctx.telemetry.flush().catch(() => {}); }, 60_000);
    ctx.telemetryTick.unref();
    ctx.keys.client.start();
    ctx.searchIndex.start();
    if (!process.env.HELP_DRILL && ctx.alerts) ctx.alerts.start();
    // Guest tickets and their emails go after HELP_GUEST_KEEP_DAYS / HELP_GUEST_EMAIL_DAYS (off unless set).
    if (!process.env.HELP_DRILL) ctx.guestRetention = require('./tickets/retention').startGuestRetention({ s: ctx.s, config, log: ctx.log || console });

    // Subscribe to the two ADR-033 topics at OpenVibe.Events (idempotent; off without HELP_EVENTS_URL and
    // HELP_EVENTS_SECRET). The consumer itself is mounted in server/app.js.
    const subscriptions = require('./events-consumer').startSubscriptions({ config, port: config.port, secret: config.events.secrets[0] || '' });
    const extra = [() => { if (subscriptions) subscriptions.stop(); if (ctx.alerts) ctx.alerts.stop(); }];
    createLifecycle({ server, ctx, extra });
    return { server, ctx };
}

if (require.main === module) {
    start().catch((err) => { console.error('[OpenVibe.Help] failed to start:', err); process.exit(1); });
}

module.exports = { start, createLifecycle };
