/*
 * Help's page-open views tracker. One disposable tracker is active per displayed <main>; openvibe-shared/boost
 * swaps <main> without a page load, so a tracker ends on the next help:boost:load (or pagehide/unload) and the
 * new <main data-view-ref> starts its own. Timing is visible seconds; a visit under five seconds never reports
 * the five-second open.
 */
(function (root) {
    'use strict';
    const ENDPOINT = 'https://openvibe.media/api/v1/views';
    const SESSION_KEY = 'ov_view_session';
    const doc = root.document;
    if (!doc) return;
    let active = null;
    let memSession = null;

    function sessionId() {
        if (memSession) return memSession;
        let kept = '';
        try { kept = root.sessionStorage.getItem(SESSION_KEY) || ''; } catch (e) { /* private mode */ }
        if (!/^[A-Za-z0-9_-]{16,32}$/.test(kept)) {
            const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
            let out = '';
            try {
                const buf = new Uint8Array(24);
                if (root.crypto && typeof root.crypto.getRandomValues === 'function') root.crypto.getRandomValues(buf);
                else for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256);
                for (let i = 0; i < buf.length; i++) out += alphabet[buf[i] % 64];
            } catch (e) {
                for (let i = 0; i < 24; i++) out += alphabet[Math.floor(Math.random() * 64)];
            }
            kept = out;
            try { root.sessionStorage.setItem(SESSION_KEY, kept); } catch (e) { /* */ }
        }
        memSession = kept;
        return kept;
    }

    function token() {
        try {
            const nav = root.navigator || {};
            if (nav.globalPrivacyControl === true || nav.doNotTrack === '1') return null;
            const bar = root.OpenVibeNavbar;
            if (bar && typeof bar.token === 'function') {
                const value = bar.token();
                return typeof value === 'string' && value ? value : null;
            }
        } catch (e) { /* */ }
        return null;
    }

    function send(ref, seconds) {
        if (typeof root.fetch !== 'function') return;
        const headers = { 'Content-Type': 'application/json' };
        const bearer = token();
        if (bearer) headers.Authorization = 'Bearer ' + bearer;
        try {
            const p = root.fetch(ENDPOINT, {
                method: 'POST',
                credentials: 'omit',
                keepalive: true,
                headers,
                body: JSON.stringify({ events: [{ ref, how: 'open', seconds: Math.max(0, Math.floor(Number(seconds) || 0)), session: sessionId() }] }),
            });
            if (p && typeof p.then === 'function') p.then(() => {}, () => {});
        } catch (e) { /* views are optional */ }
    }

    function refOfMain() {
        const main = doc.getElementById('main');
        if (!main) return null;
        const raw = main.getAttribute('data-view-ref');
        if (!raw) return null;
        try {
            const value = JSON.parse(raw);
            if (!value || typeof value !== 'object' || typeof value.service !== 'string' || typeof value.kind !== 'string' || value.id == null) return null;
            const ref = { service: String(value.service).toLowerCase(), kind: String(value.kind).toLowerCase(), id: String(value.id), site: value.site ? String(value.site) : 'help' };
            if (!/^[a-z][a-z0-9-]{1,39}$/.test(ref.service) || !/^[a-z][a-z0-9_]{1,39}$/.test(ref.kind) || !ref.id || ref.id.length > 200) return null;
            return ref;
        } catch (e) { return null; }
    }

    function start(ref) {
        send(ref, 0);
        let acc = 0;
        let mark = doc.hidden ? 0 : Date.now();
        let five = false;
        let sixty = false;
        let timer = 0;
        let stopped = false;
        const visibleMs = () => acc + (mark ? Date.now() - mark : 0);
        const arm = () => {
            if (timer || stopped || doc.hidden || (five && sixty)) return;
            const next = !five ? 5000 : 60000;
            timer = root.setTimeout(fire, Math.max(0, next - visibleMs()));
        };
        const fire = () => {
            timer = 0;
            if (stopped) return;
            const ms = visibleMs();
            if (!five && ms >= 5000) { five = true; send(ref, 5); }
            if (!sixty && ms >= 60000) { sixty = true; send(ref, 60); }
            arm();
        };
        const onVisibility = () => {
            if (stopped) return;
            if (doc.hidden) {
                if (mark) { acc += Date.now() - mark; mark = 0; }
                if (timer) { root.clearTimeout(timer); timer = 0; }
            } else if (!mark) {
                mark = Date.now();
                arm();
            }
        };
        if (typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', onVisibility);
        arm();
        return {
            stop() {
                if (stopped) return;
                stopped = true;
                if (timer) { root.clearTimeout(timer); timer = 0; }
                if (typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibility);
                send(ref, visibleMs() / 1000);
            },
        };
    }

    function swap() {
        if (active) { active.stop(); active = null; }
        const ref = refOfMain();
        if (ref) active = start(ref);
    }

    function end() { if (active) { active.stop(); active = null; } }

    function onPageshow(event) {
        if (event && event.persisted) swap();
    }

    if (typeof doc.addEventListener === 'function') doc.addEventListener('ov:boost:load', swap);
    if (typeof root.addEventListener === 'function') {
        root.addEventListener('pagehide', end);
        root.addEventListener('pageshow', onPageshow);
    }
    if (doc.readyState === 'loading' && typeof doc.addEventListener === 'function') doc.addEventListener('DOMContentLoaded', swap, { once: true });
    else swap();
}(typeof window !== 'undefined' ? window : globalThis));
