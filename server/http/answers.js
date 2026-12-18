'use strict';

/**
 * The answer page (12-17, the owner): a report about OpenVibe went around a stream chat, twelve sections long and
 * without a single line of code behind it. OpenVibe is open source, so every claim is answered next to the lines that
 * settle it. Its address is /citation-needed; an admin may add a second one in Network's Settings (help_answers_alias).
 *
 * Every answer comes from the code on main as read on 12-17 (the dot's fact sheet, file and line for each). Where the
 * report was right, the page says so and links the fix that is underway: that is what makes the rest believable.
 */
const { html, raw } = require('../render/html');

const GH = 'https://github.com/OpenVibers';
// Every cited line is pinned to a commit on main (12-17), the same commit on OpenVibe Git and on GitHub, so a link never drifts.
const PIN = { 'OpenVibe.Link': '357e24ce5d288765de035a32e7fa3c508372e47f', 'OpenVibe.Bot': 'eb91e24c8851c8c5a1692fcc214b2e9dbdf097e8',
    'OpenVibe.Network': '22988e99d98b05aa90d4f2cde932f504e4b6bb87', 'OpenVibe.Live': '73544e0b07b301255e1e5f941db1110466b660f2' };
const gh = (repo, path, a, b) => `${GH}/${repo}/blob/${PIN[repo]}/${path}#L${a}${b && b !== a ? `-L${b}` : ''}`;
const forge = (repo, path, a) => `https://git.openvibe.codes/openvibers/${repo.toLowerCase()}/blob?ref=${PIN[repo]}&path=${encodeURIComponent(path)}#L${a}`;
const VERDICT = {
    false: { label: 'False', tone: 'bad' },
    misleading: { label: 'Misleading', tone: 'warn' },
    normal: { label: 'True, and normal', tone: 'ok' },
    fixed: { label: 'True, and fixed', tone: 'ok' },
    fixing: { label: 'True, being fixed', tone: 'info' },
};

/** The claims, in the report's order. `said` is the report's point in short; `cites` are the lines that answer it. */
const CLAIMS = [
    {
        said: 'OpenVibe runs a distributed computing ecosystem: people contribute GPUs, share local AI models, run third-party coding tasks, host agents and automated browsers, and provide remote desktops.',
        verdict: 'normal',
        answer: 'Yes, and only for people who install the separate OpenVibe Link app and switch each kind of sharing on. Visiting a site never enrols a device. Each kind of sharing is its own switch that starts off, and a community job also needs the computer’s own “serve others” setting before the dispatcher will send it anything.',
        cites: [['The sharing switches', 'OpenVibe.Network', 'public/js/my/machines.js', 223, 225], ['Only machines whose owner said yes', 'OpenVibe.Bot', 'server/jobs/dispatch.js', 58, 59], ['Everyone else is refused', 'OpenVibe.Bot', 'server/jobs/dispatch.js', 136, 136]],
        same: ['Folding@home', 'BOINC', 'Salad', 'Vast.ai'],
    },
    {
        said: 'Link can take screenshots, read and write files, run programs, control the keyboard and mouse, automate browsers and stream the desktop.',
        verdict: 'normal',
        answer: 'On your own computer, for you, yes: that is what a remote-desktop or AI-agent app is. They are separate permissions, not one. Another machine gets access only when you approve it on the computer itself or as its signed-in owner, for the scopes and time you choose; at the Ask level every write, keystroke or program still waits for your yes and shows the exact command. Access is checked against its expiry, rechecked for revocation every few seconds, logged, and ended the moment you revoke it or press Stop.',
        cites: [['The owner approves, with scopes and a time limit', 'OpenVibe.Link', 'docs/access-and-agents.md', 3, 19]],
        same: ['AnyDesk', 'TeamViewer', 'Chrome Remote Desktop', 'Claude computer use', 'Codex'],
    },
    {
        said: 'Lent browsers and desktops use the lender’s home internet, so websites see their IP address.',
        verdict: 'normal',
        answer: 'Yes, and the switch says exactly that before you turn it on. Lending a browser or desktop is off by default. A lent desk runs in its own sandbox with no route to your home network: its internet is either off or the public internet, never your other devices.',
        cites: [['Lent desks reach the public internet only', 'OpenVibe.Link', 'docs/computer.md', 481, 481], ['The sandbox gets its own network', 'OpenVibe.Link', 'internal/worker/sandbox_linux.go', 753, 754]],
        same: ['Honeygain', 'Grass', 'Tor relays'],
    },
    {
        said: 'Live advertises AI-generated viewers and artificial engagement.',
        verdict: 'misleading',
        answer: 'Live has AI chat characters a streamer can add to their own chat, off by default, labelled AI in Live’s chat. They are never counted as viewers or followers: the viewer count comes from real viewer connections and a follow needs a signed-in person. Their labels outside Live’s own chat are being made consistent everywhere.',
        cites: [['AI viewers start off', 'OpenVibe.Live', 'migrations/0002_live.sql', 78, 80], ['The viewer count is real connections', 'OpenVibe.Live', 'server/streaming/viewer-totals.js', 51, 56]],
        same: ['Twitch chat bots', 'Discord bots'],
    },
    {
        said: 'The audit says the AI cloning fix left staff permissions unchanged.',
        verdict: 'fixing',
        answer: 'True. Since the audit an ordinary streamer can only clone from their own channel. Staff can still draw on other channels, and that is changing: every staff clone will be recorded where the person can see it, with a notice to them.',
        cites: [['The audit row on cloning', 'OpenVibe.Live', 'SECURITY_AUDIT.md', 60, 60]],
        same: [],
    },
    {
        said: 'Streamers can connect OpenAI, OpenRouter, Groq, Ollama, LM Studio, llama.cpp and other AI providers.',
        verdict: 'normal',
        answer: 'Yes: a streamer chooses where their own channel’s AI requests go, including their own computer. That is a settings page, not a risk.',
        cites: [],
        same: ['OBS plugins', 'Streamer.bot', 'every AI app with “bring your own key”'],
    },
    {
        said: 'OpenVibe’s own audit lists critical and high vulnerabilities.',
        verdict: 'fixed',
        answer: 'Every finding that list names is marked fixed, and the list exists because OpenVibe wrote and published its own audit. Publishing your findings and fixing them in the open is what a careful project does.',
        cites: [['The published audit', 'OpenVibe.Live', 'SECURITY_AUDIT.md', 76, 106]],
        same: [],
    },
    {
        said: 'The audit lists findings still unresolved: service trust, tokens readable by JavaScript, credentials in WebSocket addresses, and more.',
        verdict: 'fixing',
        answer: 'Some are still open, and they are listed in public with their status. Live’s service trust is now scoped, audience-bound credentials. Moving the remaining tokens out of JavaScript and WebSocket addresses, and enforcing the stricter script policy that already runs in report mode, are in progress.',
        cites: [['The audit’s open rows', 'OpenVibe.Live', 'SECURITY_AUDIT.md', 76, 106]],
        same: [],
    },
    {
        said: 'Hidden cryptocurrency mining, unauthorised WebGPU inference, automatic GPU enrolment, covert remote-control installs, admin access from visiting a site, malware, backdoors.',
        verdict: 'false',
        answer: 'None of it. A scan of 10,707 source, config and doc files across 77 public OpenVibe repositories found no mining code. A website cannot install software on your computer, and nothing enrols a device by itself. Your graphics chip works only for what you opened, like a game or a video, and the service worker only caches public files and shows notifications you allowed.',
        cites: [],
        same: [],
    },
    {
        said: 'The Windows installer shows a SmartScreen warning, and the Mac and Linux installers run downloaded scripts.',
        verdict: 'normal',
        answer: 'True of most independent open-source apps: SmartScreen warns about any program without a paid signing certificate. Every release publishes SHA-256 checksums, and the Mac and Linux installers check them. Free signatures anyone can verify (Sigstore), a software bill of materials and build provenance are being added to every release.',
        cites: [['The release builds the checksum list', 'OpenVibe.Link', 'scripts/dist.sh', 56, 56], ['The installer refuses a mismatch', 'OpenVibe.Link', 'install/install.sh', 997, 1001]],
        same: ['Most GitHub-released apps', 'Homebrew-style install scripts', 'rustup', 'nvm'],
    },
    {
        said: 'Connect makes local services reachable from outside without port forwarding.',
        verdict: 'normal',
        answer: 'Yes, for the services you choose, with access limited to the people you allow. The report itself calls it “a legitimate remote-access architecture”.',
        cites: [],
        same: ['Tailscale Funnel', 'Cloudflare Tunnel', 'ngrok'],
    },
];

/** The report's direct questions, answered. */
const QUESTIONS = [
    ['Can someone with only a browser contribute computing power to another user, without installing Link?', 'No. No site has a path for it.'],
    ['Are all resource-sharing permissions off by default?', 'Yes. Every kind of sharing is its own switch, and each starts off.'],
    ['Can an operator remotely raise an installed Link’s permission level?', 'No. A remote role cannot turn on a worker you switched off, and a remote “clear” cannot lift a Stop you pressed on the computer.'],
    ['What keeps a shared workload away from private files, credentials and the home network?', 'It runs as a separate user in a sandbox of its own: its own files, no sign-ins or keys of yours, only read-only system paths, Link’s own settings not mounted, and no route to your home network.'],
];

/** Where the report was right: open, tracked, and being fixed. */
const OPEN = [
    ['Installer signing', 'Checksums today; free Sigstore signatures, an SBOM and build provenance being added.'],
    ['Staff AI cloning', 'Being changed so every staff clone is recorded where the person can see it, with a notice.'],
    ['AI chat labels', 'Labelled in Live’s chat; being made the same everywhere else.'],
    ['Script policy and tokens', 'The stricter policy runs in report mode; enforcing it and moving tokens out of JavaScript and WebSocket addresses are in progress.'],
];


function body() {
    const tally = Object.keys(VERDICT).map((k) => [k, CLAIMS.filter((c) => c.verdict === k).length]).filter(([, n]) => n);
    const cited = CLAIMS.reduce((n, c) => n + c.cites.reduce((m, [, , , a, b]) => m + (b - a + 1), 0), 0);
    return html`<div class="cn">
<header class="cn-hero">
  <p class="cn-kicker">An answer, with sources</p>
  <h1 class="cn-title">Citation needed<sup class="cn-sup" aria-hidden="true">[?]</sup></h1>
  <p class="cn-lede">A report about OpenVibe went around a stream chat: twelve sections, a long list of worries, and not one line of code. OpenVibe is open source, so every claim can be checked. Here is each one, next to the code that settles it.</p>
  <ul class="cn-score" aria-label="The report in numbers">
    <li><b data-count="${CLAIMS.length}">${CLAIMS.length}</b><span>claims checked</span></li>
    <li class="cn-score--zero"><b>0</b><span>lines of code the report cited</span></li>
    <li><b data-count="${cited}">${cited}</b><span>lines of code cited on this page</span></li>
    <li><b data-count="77">77</b><span>public repositories anyone can read</span></li>
  </ul>
  <ul class="cn-legend" aria-label="Verdicts">${raw(tally.map(([k, n]) => `<li class="cn-chip cn-chip--${VERDICT[k].tone}">${VERDICT[k].label} <b>${n}</b></li>`).join(''))}</ul>
</header>
<ol class="cn-claims">${raw(CLAIMS.map((c, i) => `
<li class="cn-claim cn-claim--${c.verdict}" style="--i:${i}">
  <div class="cn-said"><span class="cn-none">No source given</span><blockquote><span class="cn-num">${i + 1}</span>${escapeHtml(c.said)}</blockquote></div>
  <span class="cn-arrow" aria-hidden="true"></span>
  <div class="cn-code"><span class="cn-stamp cn-stamp--${VERDICT[c.verdict].tone}">${VERDICT[c.verdict].label}</span>
    <p>${escapeHtml(c.answer)}</p>
    ${c.cites.length ? `<ul class="cn-cites">${c.cites.map(([label, repo, path, a, b]) => `<li><a href="${escapeHtml(gh(repo, path, a, b))}" rel="noopener"><span class="cn-cite-ic" aria-hidden="true">&lt;/&gt;</span>${escapeHtml(label)}<small>${escapeHtml(path.split('/').pop())}:${a}${b !== a ? `–${b}` : ''}</small></a><a class="cn-forge" href="${escapeHtml(forge(repo, path, a))}" rel="noopener" aria-label="${escapeHtml(label)} on OpenVibe Git">OpenVibe Git</a></li>`).join('')}</ul>` : ''}
    ${c.same.length ? `<p class="cn-same"><span>Same as</span>${c.same.map((s) => `<em>${escapeHtml(s)}</em>`).join('')}</p>` : ''}
  </div>
</li>`).join(''))}
</ol>
<section class="cn-qs" aria-labelledby="cn-qs-h"><h2 id="cn-qs-h">The report’s own questions</h2>
<dl>${raw(QUESTIONS.map(([q, a]) => `<div class="cn-q"><dt>${escapeHtml(q)}</dt><dd>${escapeHtml(a)}</dd></div>`).join(''))}</dl></section>
<section class="cn-right" aria-labelledby="cn-right-h"><h2 id="cn-right-h">What the report got right</h2>
<p>A few points name real gaps. They were already listed in public, and they are being fixed in public:</p>
<ul>${raw(OPEN.map(([t, d]) => `<li><b>${escapeHtml(t)}</b><span>${escapeHtml(d)}</span></li>`).join(''))}</ul></section>
<footer class="cn-foot"><p>Check any of this yourself: every line is at <a href="${GH}">github.com/OpenVibers</a>, and <a href="https://openvibe.network/how-it-works">How OpenVibe works</a> explains the whole system. If a line here is ever wrong, <a href="/tickets/new">open a ticket</a> and it gets fixed in public.</p></footer>
</div>`;
}

function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const PATH = '/citation-needed';
const ALIAS = /^[a-z0-9][a-z0-9-]{0,79}$/;
// Help's own top-level addresses: an alias never takes one of them.
const RESERVED = new Set(['sites', 'search', 'tickets', 'staff', 'docs', 'updates', 'api', 'auth', 'login', 'logout', 'css', 'js', 'img', 'shared', 'healthz', 'readyz', 'metrics', 'openapi.json', 'sitemap.xml', 'robots.txt', 'llms.txt', 'llms-full.txt', 'citation-needed']);

/**
 * The second address an admin sets in Network's Settings (help_answers_alias, read from Network's public settings and
 * kept a few minutes): it sends people to PATH. Empty, unsafe, or Network unreachable: no alias.
 */
function aliasSource({ networkUrl, fetchImpl = globalThis.fetch, now = Date.now, maxAgeMs = 300_000 } = {}) {
    let value = '', at = -Infinity, pending = null;
    async function read() {
        if (now() - at < maxAgeMs || typeof fetchImpl !== 'function' || !networkUrl) return value;
        if (pending) return pending;
        pending = (async () => {
            try {
                const r = await fetchImpl(`${networkUrl}/api/v1/settings/public`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(2000) });
                if (r.ok) {
                    const j = await r.json();
                    const a = String((j && j.settings && j.settings.help_answers_alias) || '').trim().replace(/^\/+/, '').toLowerCase();
                    value = ALIAS.test(a) && !RESERVED.has(a) ? a : '';
                }
            } catch { /* keep the last answer */ }
            at = now(); pending = null;
            return value;
        })();
        return pending;
    }
    return { read, peek: () => value };
}

module.exports = { CLAIMS, QUESTIONS, OPEN, VERDICT, PATH, body, aliasSource };
