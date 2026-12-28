'use strict';
/**
 * The ticket's "Safety" topic (plan 110, server/tickets/safety.js): with HELP_SAFETY_REPORTS on, a ticket the person
 * marks as about safety is also sent on to Network's POST /api/v1/me/reports as a site report, with the person's own
 * token, from the form and from the API alike. Off by default: no choice on the form and nothing sent. Every answer
 * that is not a site report on file (a refusal, a 5xx, no answer in time, a 401, a session that changed hands) is
 * recorded as such on the ticket and never shown as sent.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const SAME = { 'sec-fetch-site': 'same-origin' };
const TKT = /^\/tickets\/(tkt_[0-9A-HJKMNP-TV-Z]{26})$/;
const FORM = { site: 'openvibe.live', subject: 'Someone keeps messaging me', message: 'They follow me into every stream chat.', page_url: 'https://openvibe.live/watch/42', safety_reason: 'harassment' };

(async () => {
    const off = await boot();
    const offKim = off.network.addUser('kim');

    await check('off by default: no safety choice on the form, and a posted safety_reason sends nothing', async () => {
        assert.strictEqual(off.config.safetyReports.enabled, false);
        const form = await off.get('/tickets/new', { as: offKim });
        assert.strictEqual(form.status, 200, form.text);
        assert.ok(!form.text.includes('name="safety_reason"'), 'no safety field while off');
        const made = await off.get('/tickets', { as: offKim, form: FORM, headers: SAME });
        assert.strictEqual(made.status, 303, made.text);
        const api = await off.get('/api/v1/tickets', { as: offKim, json: { ...FORM }, headers: SAME });
        assert.strictEqual(api.status, 201, api.text);
        assert.strictEqual(api.json().safety, null);
        assert.strictEqual(off.network.state.reports.length, 0, 'nothing reached Network');
        assert.ok(!off.network.requests.some((r) => r.path === '/api/v1/me/reports'), 'no request to the report route');
    });
    await off.close();

    const t = await boot({ env: { HELP_SAFETY_REPORTS: '1', HELP_SAFETY_REPORTS_TIMEOUT_MS: '600' } });
    const kim = t.network.addUser('kim');
    const lee = t.network.addUser('lee');
    const rowOf = (id) => t.ctx.s.db.maybe('SELECT safety_reason, safety_report FROM help_tickets WHERE id = $1', [id]);
    const openByForm = async (form, o = {}) => {
        const made = await t.get('/tickets', { as: o.cookie ? undefined : kim, cookie: o.cookie, form, headers: SAME });
        assert.strictEqual(made.status, 303, made.text);
        const id = TKT.exec(made.headers.get('location'))[1];
        return { id, row: await rowOf(id), page: await t.get(`/tickets/${id}`, { as: kim }) };
    };
    // The same ticket sent again within two minutes is the one already saved (store.create), so a check that opens a
    // new ticket of the same words gives it a subject of its own.
    let fresh = 0;
    const anew = (form) => ({ ...form, subject: `${form.subject} (${++fresh})` });

    await check('on: the form offers the choice in plain words, every reason Network takes', async () => {
        const form = await t.get('/tickets/new', { as: kim });
        assert.ok(form.text.includes('<label for="safety_reason">Is it about safety?</label>'), form.text);
        for (const r of ['spam', 'harassment', 'impersonation', 'explicit', 'scam', 'other']) assert.ok(form.text.includes(`<option value="${r}">`), r);
        assert.ok(form.text.includes('<option value="">No</option>'));
    });

    await check('a safety ticket from the form is filed with Network as a site report, as the person', async () => {
        const { id, row, page } = await openByForm(FORM);
        assert.deepStrictEqual(row, { safety_reason: 'harassment', safety_report: 'sent' });
        assert.strictEqual(t.network.state.reports.length, 1);
        const sent = t.network.state.reports[0];
        assert.strictEqual(sent.by, kim.subject, 'with kim\'s own token');
        assert.deepStrictEqual(sent.body, { site: 'openvibe.live', reason: 'harassment', detail: FORM.message, page_url: FORM.page_url, help_ticket: id });
        assert.ok(page.text.includes('Safety: Harassment or bullying. Sent to the people who review safety reports.'), page.text);
    });

    await check('a safety ticket needs a site and a known reason; nothing is saved or sent otherwise', async () => {
        const before = t.network.state.reports.length;
        const noSite = await t.get('/tickets', { as: kim, form: { ...FORM, site: '' }, headers: SAME });
        assert.strictEqual(noSite.status, 422);
        assert.ok(noSite.text.includes('a safety report is about one OpenVibe site'), noSite.text);
        assert.ok(noSite.text.includes('<option value="harassment" selected>'), 'the choice is kept');
        const bad = await t.get('/api/v1/tickets', { as: kim, json: { ...FORM, safety_reason: 'rude' }, headers: SAME });
        assert.strictEqual(bad.status, 422);
        assert.strictEqual(t.network.state.reports.length, before);
        assert.strictEqual(Number((await t.ctx.s.db.maybe('SELECT count(*) AS n FROM help_tickets WHERE subject = $1', [FORM.subject])).n), 1, 'only the first ticket exists');
    });

    await check('a page that is not an http(s) address is left out, and the detail stays under Network\'s limits', async () => {
        const long = 'é'.repeat(10000);
        await openByForm({ ...FORM, page_url: 'javascript:alert(1)', message: long });
        const sent = t.network.state.reports[t.network.state.reports.length - 1];
        assert.strictEqual(sent.body.page_url, null);
        assert.strictEqual(sent.body.detail.length, 2000);
        assert.ok(sent.bytes < 16 * 1024, `the body fits Network's 16 kB (${sent.bytes})`);
    });

    await check('a refusal, a 5xx and an answer that is not a site report are never shown as sent', async () => {
        for (const [answer, state, words] of [
            [{ status: 400, body: { code: 'user_reports.site' } }, 'not_sent', 'It was not sent to the safety review'],
            [{ status: 404, body: { code: 'user_reports.unknown_person' } }, 'not_sent', 'It was not sent to the safety review'],
            [{ status: 503, body: {} }, 'unconfirmed', 'We could not confirm it reached the safety review'],
            [{ status: 201, body: { created: true, report: { kind: 'person', target: 'usr_x' } } }, 'not_sent', 'It was not sent'],
            [{ status: 200, body: 'not json' }, 'not_sent', 'It was not sent'],
        ]) {
            t.network.setReportAnswer(() => answer);
            const { row, page } = await openByForm(anew(FORM));
            assert.strictEqual(row.safety_report, state, JSON.stringify(answer));
            assert.ok(page.text.includes(words), `${JSON.stringify(answer)}: ${words}`);
            assert.ok(!page.text.includes('Sent to the people who review'), 'not claimed as sent');
        }
        t.network.setReportAnswer(null);
    });

    await check('no answer in time: unconfirmed, the person is not kept waiting, and the late answer changes nothing', async () => {
        let late = null;
        t.network.setReportAnswer(() => new Promise((resolve) => { late = setTimeout(() => resolve({ status: 201, body: { created: true, report: { kind: 'site', site: 'openvibe.live' } } }), 1500); }));
        const started = Date.now();
        const { id, row } = await openByForm(anew(FORM));
        assert.ok(Date.now() - started < 1400, `answered after the timeout, not the late reply (${Date.now() - started} ms)`);
        assert.strictEqual(row.safety_report, 'unconfirmed');
        await new Promise((r) => setTimeout(r, 1200));
        assert.strictEqual((await rowOf(id)).safety_report, 'unconfirmed', 'still unconfirmed after the late reply');
        clearTimeout(late);
        t.network.setReportAnswer(null);
    });

    await check('a 401 refreshes the session once and files as the same person', async () => {
        const rt = 'rt_kim_safety';
        t.network.state.refresh.set(rt, kim);
        let first = true;
        t.network.setReportAnswer(() => (first ? ((first = false), { status: 401, body: { code: 'auth.expired' } }) : null));
        const before = t.network.state.reports.length;
        const { row } = await openByForm(anew(FORM), { cookie: `${t.signIn(kim)}; help_rt=${rt}` });
        assert.strictEqual(row.safety_report, 'sent');
        assert.strictEqual(t.network.state.reports.length, before + 1);
        assert.strictEqual(t.network.state.reports[before].by, kim.subject);
        t.network.setReportAnswer(null);
    });

    await check('a session that became someone else\'s on refresh files nothing in either name', async () => {
        const rt = 'rt_lee_safety';
        t.network.state.refresh.set(rt, lee);
        t.network.setReportAnswer((_body, u) => (u.subject === kim.subject ? { status: 401, body: { code: 'auth.expired' } } : null));
        const before = t.network.state.reports.length;
        const { row } = await openByForm(anew(FORM), { cookie: `${t.signIn(kim)}; help_rt=${rt}` });
        assert.strictEqual(row.safety_report, 'not_sent');
        assert.strictEqual(t.network.state.reports.length, before, 'no report as lee for kim\'s ticket');
        t.network.setReportAnswer(null);
    });

    await check('a page with a tab or line break in it (Help keeps those) does not make Network refuse the whole report', async () => {
        const before = t.network.state.reports.length;
        const { row, page } = await openByForm({ ...FORM, page_url: 'https://openvibe.live/\nwatch/42' });
        assert.strictEqual(row.safety_report, 'sent', 'filed, not refused over the page');
        assert.strictEqual(t.network.state.reports.length, before + 1);
        assert.ok(!/[\u0000-\u001f\u007f]/.test(String(t.network.state.reports[before].body.page_url || '')), 'no control character sent');
        assert.ok(page.text.includes('Sent to the people who review safety reports.'), page.text);
    });

    await check('Network said 201 but its body never came in time: unconfirmed, not "not sent"', async () => {
        let release;
        const held = new Promise((r) => { release = r; });
        t.network.setReportAnswer((body) => ({ status: 201, held, body: { created: true, report: { kind: 'site', site: body.site, help_ticket: body.help_ticket } } }));
        try {
            const { id, row, page } = await openByForm(anew(FORM));
            assert.strictEqual(row.safety_report, 'unconfirmed', 'a filing Network accepted is never shown as not sent');
            assert.ok(page.text.includes('We could not confirm it reached the safety review'), page.text);
            release();
            assert.strictEqual((await rowOf(id)).safety_report, 'unconfirmed');
        } finally { release(); t.network.setReportAnswer(null); }
    });

    await check('Network kept an earlier open report about the site (200): this ticket is not shown as sent', async () => {
        const earlier = await openByForm(anew(FORM));
        assert.strictEqual(earlier.row.safety_report, 'sent');
        // Network's fileAboutSite: one open report per person and site; a second filing gets the open one back, 200.
        t.network.setReportAnswer((body) => ({ status: 200, body: { created: false, report: { kind: 'site', site: body.site, help_ticket: earlier.id, reason: 'harassment', status: 'open' } } }));
        try {
            const { row, page } = await openByForm({ ...FORM, safety_reason: 'scam', message: 'A different person is selling fake tickets.' });
            assert.strictEqual(row.safety_report, 'not_sent', 'Network kept the earlier report, not this ticket\'s reason and words');
            assert.ok(!page.text.includes('Sent to the people who review'), page.text);
            // The same ticket answered 200 (its own open report) is sent.
            t.network.setReportAnswer((body) => ({ status: 200, body: { created: false, report: { kind: 'site', site: body.site, help_ticket: body.help_ticket } } }));
            assert.strictEqual((await openByForm(anew(FORM))).row.safety_report, 'sent');
        } finally { t.network.setReportAnswer(null); }
    });

    await check('a safety_reason that is not text is a 422, not an internal error or its first item', async () => {
        const before = t.network.state.reports.length;
        for (const reason of [{ toString: 1 }, ['spam'], 7]) {
            const r = await t.get('/api/v1/tickets', { as: kim, json: { ...FORM, subject: 'Not text', safety_reason: reason }, headers: SAME });
            assert.strictEqual(r.status, 422, `${JSON.stringify(reason)}: ${r.text}`);
            assert.strictEqual(r.json().code, 'ticket.invalid');
        }
        assert.strictEqual(t.network.state.reports.length, before, 'nothing sent');
        assert.strictEqual(Number((await t.ctx.s.db.maybe('SELECT count(*) AS n FROM help_tickets WHERE subject = $1', ['Not text'])).n), 0, 'nothing saved');
    });

    await check('the ticket erased while its report was on the way (account deleted): the API says 404, not 500', async () => {
        t.network.setReportAnswer(async (body) => {
            await t.ctx.s.db.query('DELETE FROM help_tickets WHERE id = $1', [body.help_ticket]);
            return null;
        });
        try {
            const r = await t.get('/api/v1/tickets', { as: kim, json: anew(FORM), headers: SAME });
            assert.strictEqual(r.status, 404, r.text);
            assert.strictEqual(r.json().code, 'ticket.not_found');
        } finally { t.network.setReportAnswer(null); }
    });

    await check('the API does the same, with the Bearer token or the session', async () => {
        const before = t.network.state.reports.length;
        const bearer = await t.get('/api/v1/tickets', { bearer: t.network.userToken(lee), json: { ...FORM, safety_reason: 'scam' } });
        assert.strictEqual(bearer.status, 201, bearer.text);
        assert.deepStrictEqual(bearer.json().safety, { reason: 'scam', report: 'sent' });
        const session = await t.get('/api/v1/tickets', { as: kim, json: { ...FORM, safety_reason: 'spam' }, headers: SAME });
        assert.deepStrictEqual(session.json().safety, { reason: 'spam', report: 'sent' });
        assert.deepStrictEqual(t.network.state.reports.slice(before).map((r) => [r.by, r.body.reason, r.body.help_ticket]),
            [[lee.subject, 'scam', bearer.json().id], [kim.subject, 'spam', session.json().id]]);
        const plain = await t.get('/api/v1/tickets', { as: kim, json: { ...FORM, safety_reason: '' }, headers: SAME });
        assert.strictEqual(plain.json().safety, null, 'an ordinary ticket has no safety part');
        assert.strictEqual(t.network.state.reports.length, before + 2);
    });

    await check('a double click or a resent safety ticket opens one ticket and files one report; another reason is another ticket', async () => {
        const form = anew({ ...FORM, message: 'Pressed twice: they keep messaging me.' });
        const filed = (id) => t.network.state.reports.filter((r) => r.body.help_ticket === id).length;
        const send = () => t.get('/tickets', { as: kim, form, headers: SAME });
        const [a, b] = await Promise.all([send(), send()]);
        assert.strictEqual(a.status, 303, a.text.slice(0, 200));
        assert.strictEqual(b.status, 303, b.text.slice(0, 200));
        assert.strictEqual(a.headers.get('location'), b.headers.get('location'), 'two tickets from one double click');
        const id = TKT.exec(a.headers.get('location'))[1];
        assert.strictEqual((await send()).headers.get('location'), a.headers.get('location'), 'a resent form opens a second ticket');
        const again = await t.get('/api/v1/tickets', { as: kim, json: form, headers: SAME });
        assert.strictEqual(again.status, 201, again.text);
        assert.strictEqual(again.json().id, id, 'the API opens a second ticket of the same words');
        assert.deepStrictEqual(again.json().safety, { reason: 'harassment', report: 'sent' });
        assert.strictEqual(filed(id), 1, `${filed(id)} reports for one ticket`);
        assert.strictEqual((await rowOf(id)).safety_report, 'sent');

        // The same words with another reason, or as an ordinary ticket, are not the safety ticket already saved.
        const scam = await t.get('/api/v1/tickets', { as: kim, json: { ...form, safety_reason: 'scam' }, headers: SAME });
        assert.notStrictEqual(scam.json().id, id, 'another reason was handed the harassment ticket');
        assert.deepStrictEqual(scam.json().safety, { reason: 'scam', report: 'sent' });
        assert.strictEqual(filed(scam.json().id), 1);
        const before = t.network.state.reports.length;
        const plain = await t.get('/api/v1/tickets', { as: kim, json: { ...form, safety_reason: '' }, headers: SAME });
        assert.notStrictEqual(plain.json().id, id, 'an ordinary ticket was handed the safety ticket');
        assert.strictEqual(plain.json().safety, null);
        assert.strictEqual(t.network.state.reports.length, before, 'an ordinary ticket filed a report');
    });

    await check('tickets opened before this change read as ordinary tickets', async () => {
        const made = await t.get('/api/v1/tickets', { as: kim, json: { subject: 'Old', message: 'From before' }, headers: SAME });
        await t.ctx.s.db.query('UPDATE help_tickets SET safety_reason = NULL, safety_report = NULL WHERE id = $1', [made.json().id]);
        const page = await t.get(`/tickets/${made.json().id}`, { as: kim });
        assert.strictEqual(page.status, 200);
        assert.ok(!page.text.includes('Safety:'));
        assert.strictEqual((await t.get(`/api/v1/tickets/${made.json().id}`, { as: kim })).json().safety, null);
    });

    await t.close();

    // Main's tickets without an account (HELP_GUEST_TICKETS) share this form. A report goes as the person, with their
    // Network token, and a guest has none: their form must not offer a choice whose promise nothing would keep.
    const both = await boot({ env: { HELP_SAFETY_REPORTS: '1', HELP_GUEST_TICKETS: 'on' } });
    await check('with tickets without an account on too, the guest form offers no safety choice and sends nothing', async () => {
        const page = await both.get('/tickets/new');
        assert.strictEqual(page.status, 200, page.text);
        assert.ok(page.text.includes('action="/tickets/guest"'), 'the guest form is shown');
        assert.ok(!page.text.includes('name="safety_reason"'), 'a guest was offered a safety report that would not be sent');
        assert.ok(page.text.includes('About safety? Sign in and send it from your account'), page.text);
        const form = (page.text.match(/name="form" value="([^"]+)"/) || [])[1];
        const sent = await both.get('/tickets/guest', { form: { form, site: FORM.site, subject: FORM.subject, message: FORM.message, page_url: '', contact: '', safety_reason: 'harassment' }, headers: SAME });
        assert.strictEqual(sent.status, 201, sent.text);
        const rows = await both.ctx.s.db.many("SELECT safety_reason, safety_report FROM help_tickets WHERE requester LIKE 'guest:%'");
        assert.deepStrictEqual(rows, [{ safety_reason: null, safety_report: null }]);
        assert.strictEqual(both.network.state.reports.length, 0, 'nothing reached Network');
        const signed = await both.get('/tickets/new', { as: both.network.addUser('kim') });
        assert.ok(signed.text.includes('name="safety_reason"'), 'the signed-in form keeps the choice');
    });
    await both.close();
    done();
})();
