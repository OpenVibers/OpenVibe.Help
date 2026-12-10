'use strict';
// The empty search field's edge reads at 3:1, light themes too (12-09, UI note #440: --border was 1.31:1 on the page and
// 1.23:1 on the fill under Cloud).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
assert.match(css, /\.search-form input\[type="search"\] \{[^}]*border: 1px solid color-mix\(in srgb, var\(--text-muted, #8b98ad\) 75%, var\(--bg-secondary, #0f1729\)\);/);
console.log('search-field-edge: the search field has an edge you can see: passed');
