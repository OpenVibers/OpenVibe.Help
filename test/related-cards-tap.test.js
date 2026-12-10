'use strict';
// The whole related-question card is its link (12-09, UI note #409: the links hit at 298 x 26 inside larger cards).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
assert.match(css, /\.q-list li \{ position: relative; \}/, 'the card holds the link\'s hit area');
assert.match(css, /\.q-list li a::after \{ content: ""; position: absolute; inset: 0;/, 'the link takes the whole card');
assert.match(css, /\.q-list li a:focus-visible::after \{ outline: 2px solid/, 'and its focus ring goes round the card');
console.log('related-cards-tap: the whole related-question card is its link: passed');
