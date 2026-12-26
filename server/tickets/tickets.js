'use strict';

/**
 * What a ticket is, on both sides of the wire — the rules shared by the pages (http/pages.js) and the API
 * (http/api.js), so a form and a POST cannot disagree:
 *
 *   id         tkt_<ULID>   (msg_<ULID> for a message)
 *   state      open | waiting | solved
 *   role       person | staff   — which side of the conversation wrote a message
 *   body       plain text, at most 10 000 characters, shown escaped with its line breaks
 *
 * A page URL a person pastes is kept as text only: this service never fetches it (a caller's URL must never
 * decide what this service requests). It is shown as a link only when it parses as http(s).
 */

const STATES = ['open', 'waiting', 'solved'];
const DEFAULT_STATE = 'open';

const LIMITS = { subject: 160, body: 10000, pageUrl: 500, site: 120 };

/**
 * Where a reply reaches the person: on the ticket's own page, never by email. Help has no mail path: a staff reply is a
 * row in help_messages and nothing is sent (STATUS.json notYet: "An email side to a ticket"). Every surface that
 * describes tickets says this one sentence, word for word (SEARCH-04): the ticket promise on the pages (and so the
 * home's Markdown twin), the API guide and llms.txt. When email replies ship, change it here and only here.
 */
const REPLY_WHERE = 'Replies show on the ticket\'s page under Your tickets; they are not sent by email.';

const TICKET_ID = /^tkt_[0-9A-HJKMNP-TV-Z]{26}$/;

const isTicketId = (id) => TICKET_ID.test(String(id || ''));

/** Plain text as it will be stored: CRLF normalised, no control characters (keeping tab and newline), trimmed. */
function cleanText(value, max) {
    const s = String(value == null ? '' : value)
        .replace(/\r\n?/g, '\n')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
        .trim();
    return max != null ? s.slice(0, max) : s;
}

/**
 * The chat-removal request (/tickets/new?topic=chat-removal) starts with its questions in the message, so the form's
 * "required" never stops it. Sent back with nothing added to those questions it is no request at all, through the
 * form or the API alike.
 *
 * The form is a row of pieces: its first line, each question, and each example in brackets. Only letters and digits
 * are compared, so spacing, case, punctuation (a lone "." or "-", a deleted colon, full stop or the dot in
 * "OpenVibe.Chat") and joined lines change nothing. The first line and the questions may lose any of their words (a
 * whole question, or only " or quote" of "Message link or quote:") and are still the form's words, not an answer. An
 * example in brackets is deleted whole or kept whole: kept in part ("it is mine" of the reasons) it is the person's
 * choice, an answer. The message is unanswered when it is those words, in the form's order, and nothing else (every
 * word deleted too). Text of the person's own is an answer, even when it reuses the form's words ("Please remove a
 * message from the archive. It is mine.") or sits under a question ("It is mine.").
 *
 * A message of the first line's words alone, with none of a question or example, under a subject of the person's own
 * is a request in their own words ("Please remove a public message from the archive.") unless it is the whole first
 * line. Under the form's own subject it is the form with words deleted (only "Please" left), whatever page_url says:
 * the subject and the message then say nothing of the person's own.
 *
 * Only a message that is still that form is refused: one that keeps at least REMOVAL_MIN_WORDS of its words, or any
 * of them under the form's own subject. A short question of the same words under a subject of the person's own
 * ("Message link or quote?") is a ticket like any other.
 */
const CHAT_REMOVAL = {
    subject: 'Remove a message from the public chat archive',
    message: 'Please remove a public chat message from the OpenVibe.Chat archive.\n\nMessage link or quote:\n\nWhy it should come down (it is mine, about me, private information, or illegal):\n\nFor a relayed name: proof you control that name (a link to your profile on that platform, a post, or a profile code):\n',
};
const lettersOf = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const wordsOf = (text) => String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/**
 * What the form's message is made of, in order (REMOVAL_UNITS, letters and digits only): each word of the first line
 * and of each question, which may be deleted one by one, and each example in brackets as one unit.
 */
const REMOVAL_UNITS = CHAT_REMOVAL.message.split(/(\([^)]*\))/).flatMap((part) => (
    part.startsWith('(') ? [lettersOf(part)] : wordsOf(part))).filter(Boolean);
const REMOVAL_LETTERS = REMOVAL_UNITS.join('').length;
/** The first line's units come first in REMOVAL_UNITS; REMOVAL_LEAD is how many, REMOVAL_LEAD_LETTERS all of them. */
const REMOVAL_LEAD = wordsOf(CHAT_REMOVAL.message.split('\n')[0]).length;
const REMOVAL_LEAD_LETTERS = REMOVAL_UNITS.slice(0, REMOVAL_LEAD).join('');
const REMOVAL_SUBJECT = lettersOf(CHAT_REMOVAL.subject);
const REMOVAL_MIN_WORDS = 8;
/**
 * True when `text` (letters and digits only) is some of REMOVAL_UNITS, in their order, and nothing else, with at least
 * one unit of a question or example in it (or, when `leadAlone`, of the first line only); or is the whole first line,
 * or nothing.
 */
function onlyRemovalUnits(text, leadAlone) {
    if (text.length > REMOVAL_LETTERS) return false;
    if (text === '' || text === REMOVAL_LEAD_LETTERS) return true;
    const seen = new Set();
    // `late`: a unit after the first line (a question or an example) is already part of the match.
    const from = (at, unit, late) => {
        if (at === text.length) return late || leadAlone;
        if (unit === REMOVAL_UNITS.length) return false;
        const key = (at * REMOVAL_UNITS.length + unit) * 2 + (late ? 1 : 0);
        if (seen.has(key)) return false;
        seen.add(key);
        const piece = REMOVAL_UNITS[unit];
        return (text.startsWith(piece, at) && from(at + piece.length, unit + 1, late || unit >= REMOVAL_LEAD))
            || from(at, unit + 1, late);
    };
    return from(0, 0, false);
}
function unansweredRemoval(subject, message) {
    const formSubject = lettersOf(subject) === REMOVAL_SUBJECT;
    if (!onlyRemovalUnits(lettersOf(message), formSubject)) return false;
    return formSubject || wordsOf(message).length >= REMOVAL_MIN_WORDS;
}

/**
 * Check a new ticket. Answers { ok, fields } or { ok: false, code, detail } — one shape for the form (which
 * re-renders with the message) and the API (which sends it as problem+json).
 */
function validateNew({ site, subject, message, pageUrl }, { sites = null } = {}) {
    const fields = {
        site: cleanText(site, LIMITS.site),
        subject: cleanText(subject, LIMITS.subject + 1),
        message: cleanText(message, LIMITS.body + 1),
        pageUrl: cleanText(pageUrl, LIMITS.pageUrl + 1),
    };
    if (fields.subject.length > LIMITS.subject) return { ok: false, code: 'ticket.invalid', detail: `subject: at most ${LIMITS.subject} characters` };
    if (!fields.subject) return { ok: false, code: 'ticket.invalid', detail: 'subject: what is this about? (1 to 160 characters)' };
    if (fields.message.length > LIMITS.body) return { ok: false, code: 'ticket.invalid', detail: `message: at most ${LIMITS.body} characters` };
    if (!fields.message) return { ok: false, code: 'ticket.invalid', detail: 'message: tell us what happened (1 to 10000 characters)' };
    if (unansweredRemoval(fields.subject, fields.message)) return { ok: false, code: 'ticket.invalid', detail: 'Add the message link or quote, and why it should come down, then send it.' };
    if (fields.pageUrl.length > LIMITS.pageUrl) return { ok: false, code: 'ticket.invalid', detail: `page_url: at most ${LIMITS.pageUrl} characters` };
    if (sites && fields.site && !sites.has(fields.site)) return { ok: false, code: 'ticket.invalid', detail: 'site: pick one of the OpenVibe sites, or leave it empty' };
    fields.pageUrl = fields.pageUrl || null;
    return { ok: true, fields };
}

/** Check a reply. `role` is decided by the server (staff or person), never by the caller. */
function validateMessage({ message }) {
    const body = cleanText(message, LIMITS.body + 1);
    if (body.length > LIMITS.body) return { ok: false, code: 'ticket.invalid', detail: `message: at most ${LIMITS.body} characters` };
    if (!body) return { ok: false, code: 'ticket.invalid', detail: 'message: write something first (1 to 10000 characters)' };
    return { ok: true, fields: { body } };
}

const isState = (s) => STATES.includes(String(s || ''));

/** This service's own view of the page URL: a link only when it is an absolute http(s) URL (never javascript:). */
function pageLink(pageUrl) {
    try {
        const u = new URL(String(pageUrl));
        return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
    } catch { return null; }
}

const subjectRef = (requester) => {
    const i = String(requester).indexOf(':');
    return { type: requester.slice(0, i), id: requester.slice(i + 1) };
};

/** A ticket row → the JSON the API answers with. Messages are only included when they were asked for. */
function toWire(row, { messages = null } = {}) {
    if (!row) return null;
    const ticket = {
        id: row.id,
        requester: subjectRef(row.requester),
        site: row.site || null,
        subject: row.subject,
        state: row.state,
        page_url: row.page_url || null,
        // A safety ticket (plan 110): the reason picked and what happened to its report; null for every other one.
        safety: row.safety_reason ? { reason: row.safety_reason, report: row.safety_report || 'pending' } : null,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
    if (row.message_count != null) ticket.message_count = Number(row.message_count);
    if (messages) ticket.messages = messages;
    return ticket;
}

const toWireMessage = (row) => ({
    id: row.id,
    author: subjectRef(row.author),
    role: row.role,
    body: row.body,
    created_at: row.created_at,
});

module.exports = { STATES, DEFAULT_STATE, LIMITS, REPLY_WHERE, CHAT_REMOVAL, isTicketId, cleanText, validateNew, validateMessage, isState, pageLink, toWire, toWireMessage };
