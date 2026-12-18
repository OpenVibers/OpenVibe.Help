'use strict';

// A claim-by-claim answer with pinned evidence. Findings below describe the reviewed
// source or the explicitly named observation, not every deployment or future release.
const { html, raw } = require('../render/html');

// Reviewed snapshots, not a claim that each of these commits is deployed.
const PIN = {
    Link: '357e24ce5d288765de035a32e7fa3c508372e47f',
    Bot: 'eb91e24c8851c8c5a1692fcc214b2e9dbdf097e8',
    Network: '22988e99d98b05aa90d4f2cde932f504e4b6bb87',
    Live: '0939ef5e537aedc5beb168f316b70ef3762c290b',
    Chat: '976f932fb519a054cd05ae4c6fb9338b92b25438',
    AI: '4b68b2d36485abbad0a469a4fbae08156b0dee86',
    Media: '108f2bcec64d0df29e078af52ee18461a1a3b77f',
    Games: 'd0d4ead6b96d1a5763ddeedc7b292c2bf31f23ad',
    Shared: '09b02615a4f1250785121a1cd4b8eb71887be34b',
    Connect: '8ec6313a6ed596aa2b5c0b29e0647aaa5270248a',
};
const NETWORK_OPT_IN = '566aad079fa4e2315a3e2b2353c5c55d580cd0ab';
const pin = (label, repo, path, start, end = start, sha = PIN[repo]) => ({ label, repo: 'OpenVibe.' + repo, sha, path, start, end });
const source = {
    link: pin('Link roles and capabilities', 'Link', 'README.md', 13, 23),
    jobs: pin('Worker job types and placement', 'Link', 'docs/worker.md', 284, 298),
    jobConsent: pin('Dispatcher requires both job-sharing choices', 'Bot', 'server/jobs/dispatch.js', 51, 59),
    flags: pin('Desk and job flags default off', 'Bot', 'migrations/0037_shared_desktops_jobs.sql', 3, 11),
    inference: pin('Opting in to local inference offers', 'Link', 'docs/ai.md', 83, 141),
    sharedWorker: pin('Shared jobs and isolation', 'Link', 'docs/worker.md', 487, 502),
    approval: pin('Access scopes and owner approval', 'Link', 'docs/access-and-agents.md', 3, 40),
    levels: pin('Control levels and local Ask prompts', 'Link', 'docs/computer.md', 28, 68),
    relay: pin('Relay checks scope and expiry', 'Link', 'internal/agent/access.go', 618, 636),
    recheck: pin('Revocation recheck for live relays', 'Link', 'internal/agent/access.go', 664, 686),
    dispatch: pin('Relay dispatch log fields', 'Link', 'internal/agent/access.go', 724, 751),
    revoke: pin('Grant revocation closes matching relays', 'Link', 'internal/agent/access.go', 83, 96),
    localGate: pin('Remote role checks the local worker switch', 'Link', 'internal/agent/agent.go', 668, 699),
    role: pin('Remote configuration and local stop', 'Link', 'internal/agent/agent.go', 631, 650),
    stop: pin('Local stop and resume controls', 'Link', 'docs/computer.md', 96, 108),
    desk: pin('Shared Linux desks and required setup', 'Link', 'docs/computer.md', 468, 515),
    egress: pin('Internet policy for lent desks', 'Link', 'docs/computer.md', 573, 579),
    kernel: pin('Shared Linux egress restrictions', 'Link', 'internal/worker/egress_linux.go', 26, 45),
    lending: pin('Lending switch and public IP wording', 'Network', 'public/js/my/machines.js', 292, 311),
    ipBefore: pin('Earlier own-agent default', 'Network', 'server/link/egress.js', 29, 34),
    ipAfter: pin('Merged no-choice default', 'Network', 'server/link/egress.js', 29, 34, NETWORK_OPT_IN),
    ipMigration: pin('Migration preserves recorded choices', 'Network', 'migrations/0104_link_egress_opt_in.sql', 1, 3, NETWORK_OPT_IN),
    ipPanel: pin('Separate own-agent internet switch', 'Network', 'server/link/page.js', 210, 221, NETWORK_OPT_IN),
    ipLimits: pin('Same-owner egress controls and limits', 'Link', 'docs/link-egress.md', 3, 31),
    ipLogs: pin('Fallback and refusal log fields', 'Link', 'internal/egress/proxy.go', 329, 355),
    botDefault: pin('AI chat starts disabled', 'Live', 'server/db/database.js', 2974, 2984),
    botToggle: pin('Channel owner settings and pause', 'Live', 'server/ai/viewers/routes.js', 145, 178),
    botLabel: pin('AI badge in Live chat', 'Live', 'public/js/chat.js', 1059, 1072),
    botKiosk: pin('Kiosk relay presentation', 'Live', 'public/kiosk.html', 885, 912),
    botProfile: pin('Live menu profile lookup', 'Live', 'public/js/chat.js', 4668, 4696),
    botPost: pin('Bots post tagged chat messages', 'Live', 'server/ai/viewers/poster.js', 42, 57),
    botCount: pin('Native and imported viewer counts', 'Live', 'server/streaming/broadcast-server.js', 944, 985),
    follows: pin('Following uses authenticated identities', 'Live', 'server/social/network-follows.js', 68, 83),
    botLogs: pin('Activity log fields', 'Live', 'server/db/database.js', 3078, 3093),
    roles: pin('Global moderator and admin checks', 'Live', 'server/auth/permissions.js', 99, 111),
    clone: pin('Clone scope and prompt input', 'Live', 'server/ai/viewers/routes.js', 252, 299),
    cloneStorage: pin('Saved clone persona and samples', 'Live', 'server/ai/viewers/roster.js', 128, 169),
    cloneDelete: pin('Roster deletion and memory controls', 'Live', 'server/ai/viewers/routes.js', 202, 245),
    aiRetention: pin('Default AI run retention', 'AI', 'server/config.js', 435, 443),
    provider: pin('Streamer provider and Link picker', 'Live', 'public/fragments/dashboard.html', 383, 436),
    keys: pin('Saving and removing provider credentials', 'Live', 'server/ai/byo-credentials.js', 114, 150),
    storedKeys: pin('Provider credential encryption and audit fields', 'AI', 'server/credentials.js', 647, 679),
    providerRouting: pin('Routing with the selected credential', 'AI', 'server/providers/index.js', 1675, 1752),
    prompt: pin('Features that assemble text context', 'Live', 'server/ai/context/index.js', 137, 275),
    frames: pin('Separate vision frame inputs', 'Live', 'server/ai/stream-memory-job.js', 31, 95),
    mediaUrl: pin('Signed media URL for analysis', 'Live', 'server/ai/media-analysis.js', 215, 231),
    audio: pin('Separate transcription audio inputs', 'AI', 'server/providers/asr-run.js', 89, 103),
    auditFixes: pin('Audit findings and documented fixes', 'Live', 'SECURITY_AUDIT.md', 17, 69),
    auditRisks: pin('Audit remaining risks and next steps', 'Live', 'SECURITY_AUDIT.md', 88, 106),
    mediaClient: pin('Live scoped Media credentials', 'Live', 'server/media-client.js', 46, 65),
    mediaAuth: pin('Media service versus acting-user authority', 'Media', 'server/auth.js', 331, 369),
    browserToken: pin('Browser token handling', 'Live', 'public/js/app.js', 270, 289),
    socketToken: pin('Player socket authentication', 'Live', 'public/js/stream-player.js', 1542, 1552),
    csp: pin('Live enforced content security policy', 'Live', 'server/index.js', 406, 435),
    cspReport: pin('Separate report-only script policy', 'Live', 'server/web/assets.js', 470, 492),
    proxy: pin('Tracked Live proxy configuration', 'Live', 'deploy/nginx/openvibe.live.conf', 156, 165),
    chatCounts: pin('Dedicated Chat recount paths', 'Chat', 'server/chat/chat-server.js', 3223, 3291),
    relayTls: pin('RobotStreamer relay TLS behavior', 'Live', 'server/integrations/rs-passthrough-relay.js', 57, 92),
    analytics: pin('Live async analytics store', 'Live', 'server/analytics/store.js', 43, 57),
    rotation: pin('Owner ingest-key rotation route', 'Live', 'server/streaming/routes.js', 2259, 2282),
    gpu: pin('Games WebGPU and WebGL fallback', 'Games', 'apps/client/src/render/sceneSetup.ts', 53, 81),
    worker: pin('Shared worker cache and push handling', 'Shared', 'openvibe-sw.js', 148, 216),
    push: pin('Browser permission for notifications', 'Shared', 'notification-ui.js', 2016, 2046),
    release: pin('Link release build and upload', 'Link', '.github/workflows/release.yml', 27, 59),
    packaging: pin('Link native package creation', 'Link', 'scripts/package.sh', 29, 49),
    manifest: pin('Release checksum manifest generator', 'Link', 'scripts/dist.sh', 53, 57),
    checksum: pin('macOS and Linux installer hash checks', 'Link', 'install/install.sh', 976, 1001),
    updater: pin('Linux background update and hash check', 'Link', 'install/install.sh', 1536, 1669),
    signing: pin('Documented installer warnings', 'Link', 'docs/install.md', 14, 46),
    installModes: pin('Windows and Linux service modes', 'Link', 'docs/install.md', 257, 275),
    macService: pin('macOS system service', 'Link', 'internal/service/service.go', 87, 111),
    deviceRevoke: pin('Removing a Link machine identity', 'Link', 'docs/install.md', 145, 150),
    connectPort: pin('Selecting a local service and port', 'Link', 'docs/connect.md', 58, 95),
    connectUI: pin('Connect owner and audience controls', 'Connect', 'server/views/index.js', 104, 121),
    connectAudience: pin('Rules for owner, named and signed-in audiences', 'Connect', 'server/shares.js', 207, 226),
    connectIdentity: pin('Named shares bind to stable account IDs', 'Connect', 'docs/named-shares-identity.md', 3, 7),
    connectGate: pin('Signed host- and policy-bound access', 'Connect', 'server/edge/gate.js', 3, 17),
    connectApi: pin('Connect API key and MCP OAuth checks', 'Connect', 'server/edge/proxy.js', 219, 249),
    connectTransport: pin('Proxy forwards HTTP requests and WebSocket upgrades', 'Connect', 'server/edge/proxy.js', 430, 484),
    connectWebhook: pin('Separately enabled webhook rules', 'Connect', 'README.md', 47, 72),
    connectClose: pin('Closing a share as its owner', 'Connect', 'server/http/pages.js', 226, 235),
    connectLog: pin('Inspector redaction and request records', 'Connect', 'server/edge/inspector.js', 3, 30),
    connectAggregates: pin('Stored daily share statistics', 'Connect', 'server/shares.js', 482, 507),
};
const s = (...keys) => keys.map((key) => source[key]);

const CLAIMS = [
    {
        said: 'OpenVibe can use other people’s computers for GPUs, local models, coding jobs, agents, browsers and desktops.',
        verdict: 'supported',
        answer: [
            'Yes, when a person installs and pairs OpenVibe Link and sets up the relevant feature. Link can run the owner’s jobs and host sessions. Separately, a machine can offer inference, take community jobs, or lend isolated browsers and desktops. These lending switches start off; community jobs also require local “serve others” and server eligibility. The inference offer is its own opt-in.',
            'We found no path in the reviewed public code for a visitor’s browser alone to donate compute, enroll a machine or proxy another person’s traffic. Playing a video or rendering a game uses local resources for the feature you opened. Own-agent internet routing is a different setting; see claim 3.',
        ],
        cites: s('link', 'jobs', 'jobConsent', 'flags', 'inference', 'sharedWorker', 'gpu'),
    },
    {
        said: 'Link can capture a screen, read and write files, run programs, send files, control input and automate browsers.',
        verdict: 'supported',
        answer: [
            'Yes. These are separate permissions, not one grant. The target computer’s owner can approve another machine from the local tray or as its signed-in owner, choosing the scopes and duration. The local control level still applies. At “Ask”, a write, program or input action requests local approval, with details such as the command and folder for a terminal action. The owner can revoke a grant or use local Stop.',
            'For this relay path, Link checks scope and expiry, rechecks revocation about every five seconds while active, and logs dispatch metadata such as machine, scope and grant. This is not a log of every command payload or a guarantee that every action stops instantly. Personal remote control is separate from the sandbox for shared workloads.',
        ],
        cites: s('approval', 'levels', 'relay', 'recheck', 'dispatch', 'revoke', 'stop'),
    },
    {
        said: 'Websites can see the lender’s IP address when they are opened by a lent browser or desktop.',
        verdict: 'supported',
        answer: [
            'Yes, when the lent workload uses the lender’s public internet connection. The browser and desktop switches say that websites see the computer’s internet address. A supported shared Linux desk can have no internet access or public-only access, with private networks and the host blocked. To stop lending, turn off the relevant sharing switch or disable the local feature. We did not verify one abuse-response or retention policy that covers all lending.',
            'The separate “use my computer’s internet for my own agents” feature is for eligible same-owner sessions. The earlier source default was on; the merged Network change makes it off if there is no saved choice and preserves all recorded choices. That is a source change, not a deployment check. Owners can turn it off, set a quota and exclude sites. The own-agent proxy meters traffic and can log a session ID and hostname for fallback or refusal; “no browsing logs” would be too strong.',
        ],
        cites: s('lending', 'desk', 'egress', 'kernel', 'ipBefore', 'ipAfter', 'ipMigration', 'ipPanel', 'ipLimits', 'ipLogs'),
    },
    {
        said: 'Live offers AI chat viewers and uses them to inflate viewer and follower numbers.',
        verdict: 'mixed',
        answer: [
            'Live has AI chat characters. They start disabled and a signed-in owner controls them for their own channel. Live’s main chat has an AI badge, but the reviewed kiosk and profile surfaces do not label and distinguish bots consistently. A streamer can switch the feature off. The activity log can contain generated text and run details.',
            'The built-in characters post tagged chat messages. They do not add to Live’s native viewer count, which uses viewer connections, or create authenticated follower accounts. Live may combine native counts with imported counts from other platforms; this is not a claim about how another platform counts viewers.',
        ],
        cites: s('botDefault', 'botToggle', 'botLabel', 'botKiosk', 'botProfile', 'botPost', 'botCount', 'follows', 'botLogs'),
    },
    {
        said: 'The cloning fix left staff able to clone people across channels.',
        verdict: 'open',
        answer: [
            'Yes. The audited route limits an ordinary streamer cloning someone else to their own channel; a person can draw on their own history, and global moderators and admins can still draw on other channels. The clone can use chat samples and insights, and Live stores a roster persona with sample lines and memory. A roster owner can deactivate or delete a roster entry or clear its memory. That is not target-controlled revocation or deletion from posted chat or a provider.',
            'We found no target opt-in, dedicated successful-clone audit record or clone-specific retention limit on the audited route. The proposed staff audit and private notice is not deployed evidence or consent. Unresolved relay handles would not receive a notice. OpenVibe.AI’s general run retention is separate from Live’s roster and does not establish provider-side deletion.',
        ],
        cites: s('roles', 'clone', 'cloneStorage', 'cloneDelete', 'aiRetention'),
        more: [['Proposed staff audit and notice (not a deployment receipt)', 'https://github.com/OpenVibers/OpenVibe.Live/pull/1502']],
    },
    {
        said: 'Streamers can connect AI providers or use a local model.',
        verdict: 'supported',
        answer: [
            'Yes. The dashboard offers OpenVibe’s shared route, the streamer’s own OpenAI-compatible or Anthropic credential, or a model on their paired Link for text. OpenVibe.AI encrypts a saved credential and uses it for the selected endpoint, without shared-provider fallback on that route. Changing providers does not delete a saved key. The API supports deleting it, and it can also be revoked at the provider.',
            'What leaves depends on what is enabled: AI prompts can include recent chat and transcript excerpts, profiles or memory; separate vision or transcription paths can send frames, a signed media URL or audio chunks. OpenVibe’s source does not establish how long an outside provider retains its copy.',
        ],
        cites: s('provider', 'keys', 'storedKeys', 'providerRouting', 'prompt', 'frames', 'mediaUrl', 'audio'),
    },
    {
        said: 'OpenVibe’s own security audit reported critical and high-severity issues.',
        verdict: 'supported',
        answer: [
            'Yes. OpenVibe.Live’s audit documents findings, severities and remediations, including tighter authorization, request limits and redaction. The fixes table is a record of those changes. It is not a statement that every audit item is closed, that each mitigation is deployed, or that anyone exploited an issue. The open items are listed separately.',
        ],
        cites: s('auditFixes', 'auditRisks'),
    },
    {
        said: 'The audit has unresolved service trust, browser tokens, WebSocket credentials and script policy concerns.',
        verdict: 'open',
        answer: [
            'Yes. Live’s calls to Media have moved toward scoped, audience-bound credentials, but a call with no verified acting user can still exercise a service’s granted authority. The reviewed browser still handles a script-readable bearer, and some Live WebSocket URLs still carry credentials. The enforced Live script policy permits inline code; the stricter hash policy is report-only, not enforced.',
            'The audit also calls out proxy IP trust, chat recount cost and certificate checks for a RobotStreamer relay. Tracked proxy configuration mitigates the IP issue but deployment was not established; chat recount and relay certificate verification still needed work in the reviewed source. Live’s analytics moved to an async store. An owner route for changing an ingest key exists, but historical key rotation was not verified. These are source findings, not proof of misuse or a statement that the fixes are live.',
        ],
        cites: s('auditRisks', 'mediaClient', 'mediaAuth', 'browserToken', 'socketToken', 'csp', 'cspReport', 'proxy', 'chatCounts', 'relayTls', 'analytics', 'rotation'),
    },
    {
        said: 'OpenVibe websites mine cryptocurrency, enroll visitors’ GPUs or secretly install Link.',
        verdict: 'not_found',
        answer: [
            'The review of 77 public repositories found no recognizable mining markers in the files examined and no visitor-enrollment path. It was a source scan, not an inspection of every dependency, deployed bundle, signed-in page or user-supplied page. OpenVibe Games does use WebGPU, with a WebGL fallback, to render the game you opened.',
            'In the public check, Live, Network and Tools served the same Shared service worker. Its fetch handler caches eligible versioned, same-origin static assets, not pages, API calls, range requests or writes. It also handles push and notification clicks; enabling push asks for browser permission. Chat, Community, Design, Video, Games, OpenRestream, Codes, Locker and Report did not serve a worker at the standard paths tested. That does not rule out another path or an earlier registration. Live’s script policy limits allowed sources; it is not proof of what every page runs.',
        ],
        cites: s('link', 'gpu', 'worker', 'push', 'csp'),
    },
    {
        said: 'Link can trigger installer warnings, and macOS and Linux use a downloaded installer.',
        verdict: 'supported',
        answer: [
            'The Link v0.93.4 artifacts examined matched the release’s SHA-256 checksums. The Windows binaries had no Authenticode signature, Intel macOS was unsigned and ARM64 macOS had only an ad hoc signature, not a Developer ID signature. We found no notarization step for those artifacts. macOS and Linux installer hash checks use the same HTTPS release as the downloads; that is an integrity check, not an independent publisher signature.',
            'An eligible Linux system install can enable a root updater by default unless disabled. It checks the update script’s release hash and runs without a prompt for each update. A normal Windows service uses LocalSystem; the default macOS system service runs as root. Revoking a paired machine revokes its identity, not a copy of the downloaded artifact. Sigstore, a software bill of materials and provenance are separate follow-up work, not Windows or macOS native signing. We did not verify a reproducible build or an artifact recall mechanism for the inspected release.',
        ],
        cites: s('release', 'packaging', 'manifest', 'checksum', 'updater', 'signing', 'installModes', 'macService', 'deviceRevoke'),
        more: [['Inspected Link v0.93.4 release', 'https://github.com/OpenVibers/OpenVibe.Link/releases/tag/v0.93.4'], ['Published v0.93.4 checksum manifest', 'https://github.com/OpenVibers/OpenVibe.Link/releases/download/v0.93.4/SHA256SUMS']],
    },
    {
        said: 'Connect can publish a local app without opening a public port on the router.',
        verdict: 'supported',
        answer: [
            'Yes. Publishing is off until a signed-in owner picks one local loopback port and its audience. A normal share exposes the whole selected HTTP app, including any writes, WebSockets or event streams that the app permits. It does not expose other ports or the home network. The default is owner-only; named accounts use stable Network identities, and only staff can select all signed-in users. Anonymous public shares are rejected.',
            'Explicit API keys and MCP OAuth can authorize clients. A separately enabled webhook sends to a configured app route without interactive sign-in; the app must verify the sender. The owner can close the tunnel. A policy change rechecks later requests, but immediate termination of every already-open socket was not verified. The inspector retains recent request metadata in memory with query values redacted; daily aggregates are stored separately.',
        ],
        cites: s('connectPort', 'connectUI', 'connectAudience', 'connectIdentity', 'connectGate', 'connectApi', 'connectTransport', 'connectWebhook', 'connectClose', 'connectLog', 'connectAggregates'),
    },
];

const QUESTIONS = [
    ['Can a browser-only visitor contribute compute to another user without Link?', 'We did not find that path in the code reviewed. GPU rendering and web workers for a feature you open are not community compute donation.', s('link', 'jobs', 'gpu')],
    ['Are all resource-sharing permissions off by default?', 'Lending desks and jobs and offering inference are separate opt-ins. Own-agent internet routing is not lending: the earlier source default was on; the merged Network change defaults off if no choice is saved and preserves existing choices. This page does not certify the deployed version.', s('flags', 'inference', 'ipBefore', 'ipAfter', 'ipMigration')],
    ['Can an operator or administrator turn on sharing or override a local Stop?', 'We found no normal remote override of a locally disabled worker or local Stop. The signed-in device owner can grant access within that computer’s local ceiling. The software installer and privileged updater are a separate trust boundary.', s('role', 'localGate', 'stop', 'approval', 'updater')],
    ['What keeps shared workloads away from private files, credentials and the home network?', 'On the supported shared Linux path, an unprivileged workload uses a separate workspace and namespaces, without the host home or credentials mounted, and its egress is constrained. The host operator can still inspect workload data. An approved personal-control program instead runs with the local account’s access; the file picker’s restrictions are not a sandbox for that program.', s('sharedWorker', 'desk', 'kernel', 'levels')],
    ['Exactly what does a published Connect service expose, and to whom?', 'It publishes one whole app at the chosen loopback port, not the machine. The ordinary audience is owner-only, selected account holders, or all signed-in users if a staff owner selects that. Credentialed clients and separately enabled webhook paths follow their own rules.', s('connectPort', 'connectAudience', 'connectApi', 'connectWebhook')],
];

const OPEN = [
    ['Native installer signatures and update trust', 'Checksums are not publisher signatures. Native signing, independently verifiable update metadata and documented revocation are distinct from SBOM and provenance work.', s('release', 'checksum', 'updater')],
    ['Staff cloning and AI identity', 'Audit and notice are separate from target consent and deletion. Not every chat surface identifies AI characters consistently.', s('clone', 'cloneDelete', 'botLabel', 'botKiosk')],
    ['Script policy and sessions', 'Enforce the stricter policy only after compatibility work, and replace browser-readable and socket URL credentials. Those remain separate changes.', s('csp', 'cspReport', 'browserToken', 'socketToken')],
    ['Clearer sharing scope', 'Document traffic and retention when people lend resources, and say plainly that a normal Connect share exposes the entire selected app, which can include write routes.', s('lending', 'connectPort', 'connectAudience')],
];

const GH = 'https://github.com/OpenVibers';
const gh = ({ repo, sha, path, start, end }) => `${GH}/${repo}/blob/${sha}/${path}#L${start}${end !== start ? `-L${end}` : ''}`;
const forge = ({ repo, sha, path, start }) => `https://git.openvibe.codes/openvibers/${repo.toLowerCase()}/blob?ref=${sha}&path=${encodeURIComponent(path)}#L${start}`;
const VERDICT = {
    supported: { label: 'Supported', tone: 'ok' },
    mixed: { label: 'Needs context', tone: 'warn' },
    open: { label: 'Still open', tone: 'info' },
    not_found: { label: 'Not found in the review', tone: 'info' },
};

function renderSources(cites, more = []) {
    return `<ul class="cn-cites">${cites.map((entry) => {
        const { label, path, start, end } = entry;
        return `<li><a href="${escapeHtml(gh(entry))}" rel="noopener"><span class="cn-cite-ic" aria-hidden="true">&lt;/&gt;</span>${escapeHtml(label)}<small>${escapeHtml(path.split('/').pop())}:${start}${end !== start ? `–${end}` : ''}</small></a><a class="cn-forge" href="${escapeHtml(forge(entry))}" rel="noopener" aria-label="${escapeHtml(label)} on OpenVibe Git">OpenVibe Git</a></li>`;
    }).join('')}${more.map(([label, url]) => `<li><a href="${escapeHtml(url)}" rel="noopener">${escapeHtml(label)}</a></li>`).join('')}</ul>`;
}

function body() {
    const tally = Object.keys(VERDICT).map((k) => [k, CLAIMS.filter((c) => c.verdict === k).length]).filter(([, n]) => n);
    return html`<div class="cn">
<header class="cn-hero">
  <p class="cn-kicker">An answer, with sources</p>
  <h1 class="cn-title">Citation needed<sup class="cn-sup" aria-hidden="true">[?]</sup></h1>
  <p class="cn-lede">Questions raised about OpenVibe, answered with source code and the limits of what we could verify. The links point to specific revisions so you can check each answer yourself.</p>
  <ul class="cn-legend" aria-label="Review findings">${raw(tally.map(([k, n]) => `<li class="cn-chip cn-chip--${VERDICT[k].tone}">${VERDICT[k].label} <b>${n}</b></li>`).join(''))}</ul>
</header>
<ol class="cn-claims">${raw(CLAIMS.map((c, i) => `
<li class="cn-claim cn-claim--${c.verdict}" style="--i:${i}">
  <div class="cn-said"><blockquote><span class="cn-num">${i + 1}</span>${escapeHtml(c.said)}</blockquote></div>
  <span class="cn-arrow" aria-hidden="true"></span>
  <div class="cn-code"><span class="cn-stamp cn-stamp--${VERDICT[c.verdict].tone}">${VERDICT[c.verdict].label}</span>
    ${c.answer.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}
    ${renderSources(c.cites, c.more)}
  </div>
</li>`).join(''))}
</ol>
<section class="cn-qs" aria-labelledby="cn-qs-h"><h2 id="cn-qs-h">Direct questions</h2>
<dl>${raw(QUESTIONS.map(([q, a, cites]) => `<div class="cn-q"><dt>${escapeHtml(q)}</dt><dd>${escapeHtml(a)}${renderSources(cites)}</dd></div>`).join(''))}</dl></section>
<section class="cn-right" aria-labelledby="cn-right-h"><h2 id="cn-right-h">What still needs work</h2>
<p>These are gaps to address, not proof of misuse or a list of changes that have already shipped.</p>
<ul>${raw(OPEN.map(([t, d]) => `<li><b>${escapeHtml(t)}</b><span>${escapeHtml(d)}</span></li>`).join(''))}</ul></section>
<footer class="cn-foot"><p>Browse the <a href="${GH}">public source repositories</a> or read <a href="https://openvibe.network/how-it-works">How OpenVibe works</a>. To flag a correction, <a href="/tickets/new">open a support ticket</a>.</p></footer>
</div>`;
}

function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const PATH = '/citation-needed';
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/;
// Help's owned paths and namespaces. Keep these in sync with Network's setting validation.
const RESERVED = new Set([
    'a', 'sites', 'search', 'tickets', 'staff', 'docs', 'updates', 'api', 'auth', 'internal', 'login', 'logout',
    'css', 'js', 'img', 'shared', 'healthz', 'readyz', 'metrics', 'openapi.json', 'sitemap.xml',
    'feed.xml', 'feed.atom', 'robots.txt', 'llms.txt', 'llms-full.txt', 'citation-needed',
    'terms', 'privacy', 'dmca', 'refunds', 'contact', 'how-it-works', 'stats',
]);

function normalizeAlias(input) {
    if (typeof input !== 'string') return '';
    const segment = input.trim().replace(/^\//, '');
    if (!ALIAS.test(segment)) return '';
    const lower = segment.toLowerCase();
    return RESERVED.has(lower) ? '' : lower;
}

/** A successful read is cached briefly. A failed refresh disables the alias and retries sooner. */
function aliasSource({ networkUrl, fetchImpl = globalThis.fetch, now = Date.now, maxAgeMs = 300_000, retryAgeMs = 10_000 } = {}) {
    let value = '', expiresAt = -Infinity, pending = null;
    async function read() {
        if (now() < expiresAt || typeof fetchImpl !== 'function' || !networkUrl) return value;
        if (pending) return pending;
        pending = Promise.resolve().then(async () => {
            try {
                const r = await fetchImpl(`${networkUrl.replace(/\/+$/, '')}/api/v1/settings/public`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(2000) });
                if (!r.ok) throw new Error('public settings unavailable');
                const j = await r.json();
                value = normalizeAlias(j?.settings?.help_answers_alias);
                expiresAt = now() + maxAgeMs;
            } catch {
                value = '';
                expiresAt = now() + retryAgeMs;
            }
            return value;
        }).finally(() => { pending = null; });
        return pending;
    }
    return { read, peek: () => now() < expiresAt ? value : '' };
}

module.exports = { CLAIMS, QUESTIONS, OPEN, VERDICT, PATH, body, aliasSource, normalizeAlias };
