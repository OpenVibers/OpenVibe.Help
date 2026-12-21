'use strict';
// RSS/Atom/JSON feeds for the public help answers (seo.feedXml), ETag and 304, head links, llms Feeds line.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');

const STATUS_UPDATED = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'STATUS.json'), 'utf8')).updated;
const atomProblems = (xml) => {
    const out = [];
    if (!/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom"/.test(xml)) out.push('Atom root');
    for (const [name, re] of [['id', /<id>[^<]+<\/id>/], ['title', /<title>[^<]+<\/title>/], ['updated', /<updated>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z<\/updated>/], ['feed author', /<author><name>OpenVibe\.Help<\/name><uri>https:\/\/openvibe\.help\/<\/uri><\/author>/]]) {
        if (!re.test(xml)) out.push(name);
    }
    for (const entry of xml.match(/<entry>[\s\S]*?<\/entry>/g) || []) {
        for (const [name, re] of [['entry id', /<id>[^<]+<\/id>/], ['entry title', /<title>[^<]+<\/title>/], ['entry link', /<link href="https:\/\/openvibe\.help\/a\/[^"]+"\/>/], ['entry updated', /<updated>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z<\/updated>/]]) {
            if (!re.test(entry)) out.push(name);
        }
    }
    return out;
};
const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));

(async () => {
    const t = await boot();
    try {
        const article = t.ctx.catalog.articles[0];
        assert.ok(article, 'the catalog has public answers');
        await check('RSS and Atom list public answers, valid Atom with stable updated and validators', async () => {
            const rss = await t.get('/feed.xml');
            assert.strictEqual(rss.status, 200, rss.text);
            assert.match(rss.headers.get('content-type'), /^application\/rss\+xml/);
            assert.strictEqual(rss.headers.get('cache-control'), 'public, max-age=300');
            assert.ok(rss.headers.get('etag'));
            assert.ok(rss.text.includes('<rss version="2.0"') && rss.text.includes('<lastBuildDate>'));
            assert.ok(rss.text.includes(xmlEsc(article.question)), 'the first answer is in RSS');
            assert.ok(!rss.text.includes('/tickets') && !rss.text.includes('/staff') && !rss.text.includes('/auth/'), 'private paths stay out');
            assert.strictEqual((await t.get('/feed.xml', { headers: { 'if-none-match': rss.headers.get('etag') } })).status, 304);
            assert.strictEqual((await t.get('/feed.xml', { headers: { 'if-none-match': '"stale"' } })).status, 200);

            const atom = await t.get('/feed.atom');
            const again = await t.get('/feed.atom');
            assert.strictEqual(atom.status, 200, atom.text);
            assert.match(atom.headers.get('content-type'), /^application\/atom\+xml/);
            assert.deepStrictEqual(atomProblems(atom.text), []);
            assert.strictEqual(atom.text, again.text, 'the feed is byte-identical between calls');
            assert.ok(atom.text.includes(`<updated>${STATUS_UPDATED}T00:00:00.000Z</updated>`), 'updated comes from the committed content date');
            const entries = atom.text.match(/<entry>[\s\S]*?<\/entry>/g) || [];
            assert.ok(entries.length > 0 && entries.length <= 50, `at most 50 answers, got ${entries.length}`);
            assert.ok(atom.text.includes(xmlEsc(article.question)));
            assert.ok(!atom.text.includes('/tickets') && !atom.text.includes('/staff') && !atom.text.includes('/auth/'));
            assert.strictEqual((await t.get('/feed.atom', { headers: { 'if-none-match': atom.headers.get('etag') } })).status, 304);

            const json = await t.get('/feed.json');
            const jsonAgain = await t.get('/feed.json');
            assert.strictEqual(json.status, 200, json.text);
            assert.match(json.headers.get('content-type'), /^application\/feed\+json/);
            assert.strictEqual(json.headers.get('cache-control'), 'public, max-age=300');
            assert.ok(json.headers.get('etag'));
            assert.strictEqual(json.text, jsonAgain.text, 'the JSON feed is byte-identical between calls');
            const feed = JSON.parse(json.text);
            assert.strictEqual(feed.version, 'https://jsonfeed.org/version/1.1');
            assert.strictEqual(feed.title, 'OpenVibe.Help — answers');
            assert.strictEqual(feed.home_page_url, 'https://openvibe.help/sites');
            assert.strictEqual(feed.feed_url, 'https://openvibe.help/feed.json');
            assert.strictEqual(feed.description, 'OpenVibe.Help is the help and support centre for every OpenVibe site: search the answers each site gives about itself, browse them by site, and open a support ticket that stays one conversation.');
            assert.deepStrictEqual(feed.authors, [{ name: 'OpenVibe.Help', url: 'https://openvibe.help/' }]);
            assert.ok(Array.isArray(feed.items) && feed.items.length > 0 && feed.items.length <= 50, 'at most 50 answers');
            const first = feed.items[0];
            assert.strictEqual(first.id, `https://openvibe.help${article.path}`);
            assert.strictEqual(first.url, `https://openvibe.help${article.path}`);
            assert.strictEqual(first.title, String(article.question).slice(0, 160));
            assert.ok(first.content_text.includes(String(article.answer).replace(/\s+/g, ' ').trim().slice(0, 100)));
            assert.ok(first.content_text.endsWith(`(Answered by ${article.siteName}.)`));
            assert.strictEqual(first.date_published.slice(0, 10), STATUS_UPDATED);
            assert.ok(!json.text.includes('/tickets') && !json.text.includes('/staff') && !json.text.includes('/auth/'), 'private paths stay out');
            assert.strictEqual((await t.get('/feed.json', { headers: { 'if-none-match': json.headers.get('etag') } })).status, 304);
            assert.strictEqual((await t.get('/feed.json', { headers: { 'if-none-match': '"stale"' } })).status, 200);
        });

        await check('head links on home and sites, and llms.txt Feeds line', async () => {
            for (const path of ['/', '/sites']) {
                const page = await t.get(path);
                assert.strictEqual(page.status, 200, path);
                assert.ok(page.text.includes('type="application/rss+xml"') && page.text.includes('href="/feed.xml"'), `${path}: RSS link`);
                assert.ok(page.text.includes('type="application/atom+xml"') && page.text.includes('href="/feed.atom"'), `${path}: Atom link`);
                assert.ok(page.text.includes('type="application/feed+json"') && page.text.includes('href="/feed.json"'), `${path}: JSON Feed link`);
            }
            const llms = await t.get('/llms.txt');
            assert.ok(llms.text.includes('https://openvibe.help/feed.xml'));
            assert.ok(llms.text.includes('https://openvibe.help/feed.atom'));
            assert.ok(llms.text.includes('https://openvibe.help/feed.json'));
            assert.ok(/Feeds/.test(llms.text));
        });
    } finally { await t.close(); }
    done();
})();
