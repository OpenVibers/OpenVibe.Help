'use strict';
// A site with no answers yet says so in plain words, never "manifest" (12-16, Codex's UI note #1436: Git's help page
// said "This site's manifest has no questions yet").
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'http', 'pages.js'), 'utf8');
assert.ok(!/manifest has no questions/.test(src), 'no internal word in the empty state');
assert.ok(src.includes("Nobody has written answers for ${site.name || site.domain} here yet."), 'plain words, with the site named');
console.log('no-questions-plain: an empty help page speaks plainly');
