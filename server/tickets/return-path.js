'use strict';

const MAX_RETURN_PATH = 4096;
const MAX_ENCODED_RETURN = 3800;
const BASE = 'https://openvibe.help';

function ticketPrefillToken({ site = '', page = '', topic = '' } = {}) {
    return Buffer.from(JSON.stringify({ v: 1, s: String(site || ''), p: String(page || ''), t: String(topic || '') })).toString('base64url');
}

function compactTicketPath(path) {
    if (typeof path !== 'string' || !path) return '/';
    if (path.length <= MAX_RETURN_PATH && encodeURIComponent(path).length <= MAX_ENCODED_RETURN) return path;
    let u = null;
    try { u = new URL(path, BASE); } catch { return '/'; }
    if (u.origin !== BASE || u.pathname !== '/tickets/new') return '/';
    const prefill = u.searchParams.get('prefill');
    if (prefill && /^[A-Za-z0-9_-]{1,4096}$/.test(prefill)) return `/tickets/new?prefill=${prefill}`;
    const token = ticketPrefillToken({
        site: u.searchParams.get('site') || '',
        page: u.searchParams.get('page') || '',
        topic: u.searchParams.get('topic') || '',
    });
    return `/tickets/new?prefill=${token}`;
}

module.exports = { compactTicketPath, ticketPrefillToken, MAX_RETURN_PATH, MAX_ENCODED_RETURN };
