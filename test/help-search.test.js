'use strict';
/**
 * /search and GET /api/v1/articles?q=: the help centre's own articles ranked by a fixed, explainable score, and
 * OpenVibe.Search's public API for the "From across OpenVibe" half. The network half is a local stand-in
 * (test/helpers/search-provider.js) — the real search.openvibe.network is never called from a test — and its
 * failure is shown as a failure, with the articles still there.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { startSearch } = require('./helpers/search-provider');
const { searchArticles, scoreArticle, termList, markTerms } = require('../server/search');
const { createCatalog } = require('../server/catalog');

/** A tiny catalog with known overlaps, for the scoring rules themselves. */
const FIXTURE = (() => {
    const mk = (site, siteName, slug, question, answer) => ({ site, siteName, slug, question, answer, path: `/a/${site}/${slug}` });
    const articles = [
        mk('s', 'Stream', 'go-live', 'Can I go live from a browser?', 'Yes. Press Go Live and allow your camera and microphone.'),
        mk('s', 'Stream', 'restream', 'Can I restream to Twitch and YouTube?', 'Yes, ingest once and send the stream to every platform at once.'),
        mk('o', 'Other', 'price', 'What does it cost?', 'It is free within the published limits.'),
    ];
    return {
        articles,
        byId: new Map([['s', { id: 's', name: 'Stream', oneLine: 'Streams, clips and chat', tagline: 'Streams', keywords: 'live stream', domain: 's.example' }], ['o', { id: 'o', name: 'Other', oneLine: 'Something else', tagline: '', keywords: '', domain: 'o.example' }]]),
    };
})();

(async () => {
    const search = await startSearch();
    let clock = Date.UTC(2026, 9, 8, 12, 0, 0);
    const t = await boot({ env: search.env, now: () => clock });

    await check('the score: the question beats the answer, the answer beats the site blurb, and nothing unrelated', () => {
        assert.deepStrictEqual(termList('a b of the restream'), ['restream'], 'one-letter words and stop words are not terms');
        assert.deepStrictEqual(termList('Restream restream RESTREAM'), ['restream'], 'the same word counts once');
        const onQuestion = scoreArticle({ question: 'Can I restream?', answer: '', siteText: '' }, 'restream');
        const onAnswer = scoreArticle({ question: 'Can I do it?', answer: 'You can restream.', siteText: '' }, 'restream');
        const onSite = scoreArticle({ question: 'What is this?', answer: 'It is a tool.', siteText: 'OpenVibe.Restream' }, 'restream');
        assert.ok(onQuestion > onAnswer && onAnswer > onSite, `${onQuestion} ${onAnswer} ${onSite}`);
        assert.strictEqual(scoreArticle({ question: 'What is this?', answer: 'It is a tool.', siteText: '' }, 'banana'), 0);
        assert.strictEqual(scoreArticle({ question: 'What is this?', answer: '', siteText: '' }, 'a'), 0, 'a one-letter query ranks nothing');
        const phrase = scoreArticle({ question: 'Can I go live from a browser?', answer: '', siteText: '' }, 'go live from a browser');
        const terms = scoreArticle({ question: 'Can I go live from a browser?', answer: '', siteText: '' }, 'go browser live');
        assert.ok(phrase > terms, 'a phrase hit is worth more than the same words scattered');
    });

    await check('the ranking over the fixture: the best question first, and only matches', () => {
        const hits = searchArticles(FIXTURE, 'restream twitch', { limit: 10 });
        assert.deepStrictEqual(hits.map((h) => h.article.slug), ['restream'], 'the wrong article matched');
        // "live" is in the Stream site's own keywords, so both of its questions match and the unrelated site does not.
        const live = searchArticles(FIXTURE, 'live', { limit: 10 });
        assert.deepStrictEqual(live.map((h) => h.article.site), ['s', 's']);
        assert.deepStrictEqual(searchArticles(FIXTURE, 'zzz', { limit: 10 }), []);
        assert.deepStrictEqual(searchArticles(FIXTURE, '', { limit: 10 }), [], 'an empty query ranks nothing');
    });

    await check('the ranking over the real catalog: a real question comes back with a snippet', () => {
        const catalog = createCatalog({ now: () => clock });
        const hits = searchArticles(catalog, 'take control of my computer', { limit: 5 });
        assert.ok(hits.length > 0, 'no hits for a real question');
        assert.match(hits[0].article.question, /control/i);
        assert.ok(hits[0].snippet.length > 0 && hits[0].snippet.length <= 240);
    });

    await check('account words: "passwords", "login", "log in" and "locked out" find the password answer', () => {
        assert.deepStrictEqual(termList("can't log in"), ['login'], '"log in" is one word, so "log" never matches "blog"');
        assert.deepStrictEqual(termList('locked out'), ['lockout'], '"locked out" is one word, so "out" never matches "router"');
        const account = { question: 'How do I reset my password?', answer: 'On the sign-in page press Forgot password.', siteText: '' };
        const blog = { question: 'Can anyone have a blog here?', answer: 'Yes, and the blog comes out on a router-free address.', siteText: '' };
        for (const q of ['passwords', 'pw', 'login', 'log in', "can't log in", 'locked out', 'forgot']) {
            assert.ok(scoreArticle(account, q) > 0, `"${q}" does not find the password answer`);
            assert.ok(scoreArticle(account, q) > scoreArticle(blog, q), `"${q}" ranks a blog answer above the password answer`);
        }
        const catalog = createCatalog({ now: () => clock });
        const reset = catalog.articles.find((a) => a.site === 'openvibe.network' && /password/i.test(a.question));
        assert.ok(reset, 'the pinned Contracts have no password question on openvibe.network');
        for (const q of ['password', 'passwords', 'forgot my pw', 'login', "can't log in", 'locked out of my account']) {
            const hits = searchArticles(catalog, q, { limit: 5 });
            assert.ok(hits.length, `"${q}" found nothing`);
            assert.strictEqual(hits[0].article.path, reset.path, `"${q}" ranks ${hits[0].article.path} first`);
        }
    });

    await check('/search?q=passwords links the password answer and marks the word it matched', async () => {
        const r = await t.get('/search?q=passwords');
        assert.strictEqual(r.status, 200);
        assert.ok(!r.text.includes('No article matches'), 'the page found no article for "passwords"');
        assert.ok(r.text.includes('/a/openvibe.network/how-do-i-reset-my-password'), 'no link to the password answer');
        assert.ok(/<mark>password<\/mark>/i.test(r.text), 'the matched word is not marked');
    });

    await check('password-change: "change my password" and "new password" rank the password answer first, ahead by more than a tie', async () => {
        assert.deepStrictEqual(termList('change my password'), ['passwordchange'], '"change my password" is one word, so "change" never matches a plan change');
        assert.deepStrictEqual(termList('new password'), ['passwordchange'], '"new password" is one word, so "new" never matches new jobs');
        const reset = { question: 'How do I reset my password?', answer: 'On the sign-in page press Forgot password.', siteText: '' };
        const plan = { question: 'What happens when a plan changes?', answer: 'A change publishes a new version.', siteText: '' };
        const jobs = { question: 'Can it tell me when new jobs match?', answer: 'Saved searches show how many listings are new.', siteText: '' };
        for (const q of ['change my password', 'new password', 'update my pw', 'password change']) {
            assert.ok(scoreArticle(reset, q) > 0, `"${q}" does not find the password answer`);
            assert.strictEqual(scoreArticle(plan, q), 0, `"${q}" matches the plan-change answer`);
            assert.strictEqual(scoreArticle(jobs, q), 0, `"${q}" matches the new-jobs answer`);
        }
        assert.ok(scoreArticle(plan, 'change my plan') > 0 && scoreArticle(jobs, 'new jobs') > 0, '"change" and "new" stopped working on their own');
        const catalog = createCatalog({ now: () => clock });
        const path = '/a/openvibe.network/how-do-i-reset-my-password';
        for (const q of ['change my password', 'new password', 'how do I change my password', 'change password', 'set a new password', 'reset password', 'reset my password']) {
            const hits = searchArticles(catalog, q, { limit: 5 });
            assert.ok(hits.length, `"${q}" found nothing`);
            assert.strictEqual(hits[0].article.path, path, `"${q}" ranks ${hits[0].article.path} first`);
            assert.ok(!hits[1] || hits[0].score > hits[1].score, `"${q}" only ties ${hits[1] && hits[1].article.path} (${hits[0].score})`);
        }
        // "reset" and "password" used to count as two words; one folded word must not lose to a word about a site.
        for (const q of ['reset password live', 'password reset stream', 'reset password chat']) {
            const hits = searchArticles(catalog, q, { limit: 5 });
            assert.strictEqual(hits[0].article.path, path, `"${q}" ranks ${hits[0].article.path} (${hits[0].score}) above the password answer`);
            assert.ok(hits[0].score > hits[1].score, `"${q}" only ties ${hits[1].article.path} (${hits[0].score})`);
        }
        for (const q of ['change my password', 'new password']) {
            const api = (await t.get(`/api/v1/articles?q=${encodeURIComponent(q)}`)).json();
            assert.strictEqual(api.articles[0].url, path, `the JSON ranks ${api.articles[0].url} first for "${q}"`);
            const page = await t.get(`/search?q=${encodeURIComponent(q)}`);
            const first = (page.text.match(/<li><a href="([^"]+)" data-ov-view="help:question:/) || [])[1];
            assert.strictEqual(first, path, `the page ranks ${first} first for "${q}"`);
        }
        assert.strictEqual(String(markTerms('How do I reset my password? A new version changes the plan.', 'change my password')),
            'How do I <mark>reset my password</mark>? A new version changes the plan.', 'the phrase is not marked whole, or "change"/"new" are marked alone');
    });

    await check('account-intent-and-spans: an answer that says "locked out" ranks first, marked whole, in the page and the JSON alike', async () => {
        const locked = {
            site: 'openvibe.network', siteName: 'OpenVibe.Network', siteState: 'live', siteUrl: 'https://openvibe.network',
            slug: 'why-is-my-account-temporarily-locked-out', question: 'Why is my account temporarily locked out?',
            answer: 'After too many wrong tries we pause it for 15 minutes. Wait, then try again.',
            path: '/a/openvibe.network/why-is-my-account-temporarily-locked-out', anchor: 'locked', provenance: null,
        };
        const reset = { question: 'How do I reset my password?', answer: 'On the sign-in page press Forgot password. If you sign in with a linked account such as Google, use that instead.', siteText: '' };
        for (const q of ['locked out', 'account locked out', 'my account is locked out', 'temporarily locked-out account', 'account temporarily locked out']) {
            assert.ok(scoreArticle({ ...locked, siteText: '' }, q) > scoreArticle(reset, q), `"${q}" ranks the password answer above the one that says "locked out"`);
        }
        assert.strictEqual(String(markTerms(locked.question, 'temporarily locked-out account')),
            'Why is my <mark>account</mark> <mark>temporarily</mark> <mark>locked out</mark>?', 'the phrase is not marked whole');
        const articles = t.ctx.catalog.articles;
        articles.push(locked);
        try {
            const q = 'account locked out';
            const api = (await t.get(`/api/v1/articles?q=${encodeURIComponent(q)}`)).json();
            assert.strictEqual(api.articles[0].url, locked.path, `the JSON ranks ${api.articles[0].url} first`);
            const page = await t.get(`/search?q=${encodeURIComponent(q)}`);
            const order = [...page.text.matchAll(/<li><a href="([^"]+)" data-ov-view="help:question:/g)].map((m) => m[1]);
            assert.deepStrictEqual(order, api.articles.slice(0, order.length).map((a) => a.url), 'the page and the JSON rank differently');
            assert.ok(page.text.includes('<mark>locked out</mark>'), 'the page does not mark "locked out" whole');
        } finally { articles.splice(articles.indexOf(locked), 1); }
    });

    await check('full-token-highlights: "signing in" is marked whole, and an account word never matches inside another word', () => {
        assert.deepStrictEqual(termList('signing in'), ['signin']);
        assert.strictEqual(String(markTerms('After too many tries, signing in pauses.', 'signing in')), 'After too many tries, <mark>signing in</mark> pauses.');
        assert.strictEqual(String(markTerms('Log-on, logged in, Sign-in.', 'login')), '<mark>Log-on</mark>, <mark>logged in</mark>, <mark>Sign-in</mark>.');
        const unrelated = { question: 'Can I install the PWA?', answer: 'Yes, then preset the theme and design on a blog.', siteText: '' };
        for (const q of ['forgot pw', 'pwd', 'signing in', 'log in', 'locked out']) {
            assert.strictEqual(scoreArticle(unrelated, q), 0, `"${q}" matches part of an unrelated word`);
            assert.ok(!String(markTerms(`${unrelated.question} ${unrelated.answer}`, q)).includes('<mark>'), `"${q}" marks part of an unrelated word`);
        }
        assert.strictEqual(String(markTerms('Use your recovery codes.', 'locked out')), 'Use your <mark>recovery codes</mark>.');
        assert.ok(scoreArticle({ question: 'Can I go live?', answer: 'Yes, as a livestream.', siteText: '' }, 'stream') > 0, 'an ordinary word stopped matching inside a longer one');
    });

    await check('/search?q= shows both sections: the help articles and, through the stand-in, OpenVibe.Search', async () => {
        search.requests.length = 0;
        const r = await t.get('/search?q=agent');
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.ok(r.text.includes('Help articles'), 'no help-articles section');
        assert.ok(r.text.includes('From across OpenVibe'), 'no network section');
        assert.ok(r.text.includes('/a/openvibe.actor/'), 'no article link in the results');
        assert.ok(r.text.includes('https://openvibe.live/@openvibe/actor-explained'), 'the network result is missing');
        assert.ok(r.text.includes('OpenVibe.Actor explained'), 'the network result title is missing');
        assert.ok(r.text.includes('<mark>agent</mark>') || /<mark>Agent<\/mark>/.test(r.text), 'the query is not marked in the results');
        assert.strictEqual(search.requests.length, 1, 'the stand-in was called once');
        assert.strictEqual(search.requests[0].query, 'agent');
        assert.strictEqual(search.requests[0].limit, '8');
        assert.strictEqual(search.requests[0].userAgent, 'OpenVibeHelp/0.1 (+https://openvibe.help)');
    });

    await check('the network answer is cached for five minutes: the same query is asked once', async () => {
        search.requests.length = 0;
        await t.get('/search?q=agent');
        assert.strictEqual(search.requests.length, 0, 'a cached query called the network again');
        clock += 4 * 60_000;
        await t.get('/search?q=agent');
        assert.strictEqual(search.requests.length, 0, 'the cache expired early');
        clock += 2 * 60_000;
        await t.get('/search?q=agent');
        assert.strictEqual(search.requests.length, 1, 'the cache did not expire after five minutes');
    });

    await check('a query with no article match still shows the network section, and says so honestly', async () => {
        search.requests.length = 0;
        const r = await t.get('/search?q=fluxcapacitor');
        assert.strictEqual(r.status, 200);
        assert.ok(r.text.includes('No article matches'), 'the articles section did not say it found nothing');
        assert.ok(r.text.includes('OpenVibe.Actor explained'), 'the network section is missing');
    });

    await check('OpenVibe.Search failing degrades to the articles alone, and the page says what happened', async () => {
        search.state.fail = 'error';
        try {
            const r = await t.get('/search?q=computer');
            assert.strictEqual(r.status, 200, 'a failed network search must not fail the page');
            assert.ok(r.text.includes('Help articles'), 'the articles are gone');
            assert.ok(r.text.includes('/a/openvibe.actor/'), 'no article results');
            assert.ok(!r.text.includes('OpenVibe.Actor explained'), 'a stale network result was shown');
            assert.ok(/could not be reached|answered 500/.test(r.text), 'the page does not say the network search failed');
        } finally { search.state.fail = null; }
        const back = await t.get('/search?q=computer');
        assert.ok(back.text.includes('OpenVibe.Actor explained'), 'the network did not recover');
    });

    await check('a timeout is a failure too, not a hang', async () => {
        search.state.fail = 'timeout';
        try {
            const r = await t.get('/search?q=browser');
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes('Help articles'));
            assert.ok(/could not be reached/.test(r.text), 'no failure notice');
        } finally { search.state.fail = null; }
    });

    await check('an answer without a results list is treated as a failure, not as an empty index', async () => {
        search.state.fail = 'garbage';
        try {
            const r = await t.get('/search?q=stream');
            assert.ok(/could not be reached/.test(r.text), 'a malformed answer was shown as "nothing found"');
        } finally { search.state.fail = null; }
    });

    await check('an empty search asks nobody, and reflects the query escaped', async () => {
        search.requests.length = 0;
        const empty = await t.get('/search');
        assert.strictEqual(empty.status, 200);
        assert.strictEqual(search.requests.length, 0, 'an empty query still called the network');
        assert.ok(!empty.text.includes('From across OpenVibe'), 'sections rendered without a query');
        const nasty = await t.get(`/search?q=${encodeURIComponent('"<script>alert(1)</script>')}`);
        assert.strictEqual(nasty.status, 200);
        assert.ok(!nasty.text.includes('<script>alert(1)</script>'), 'the query was reflected raw');
    });

    await check('GET /api/v1/articles?q= answers the same ranking as JSON', async () => {
        const r = await t.get('/api/v1/articles?q=computer');
        assert.strictEqual(r.status, 200);
        const body = r.json();
        assert.ok(body.count > 0 && body.articles.every((a) => a.snippet && a.url.startsWith('/a/')));
        assert.ok(body.articles[0].score >= (body.articles[1] ? body.articles[1].score : 0));
    });

    await t.close();
    await search.close();
    done();
})().catch(async (err) => { console.error(err); try { await search.close(); } catch { /* gone */ } process.exit(1); });
