'use strict';
/**
 * M7-2 audit (owner, 12-20) on openvibe.help: measured live at 390+1280 dark/light.
 *   - inline <code> inside the small provenance line rendered at 11.97px (.88em of .85rem);
 *   - breadcrumb links measured 19px tall to a finger;
 *   - the one-account network groups' glyphs are hard-sized 14px inline SVGs beside 18-24px words.
 * All three are this site's own app.css rules (the stretched related-question cards already give the
 * whole card as the target, so their 26px link boxes are not findings).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');

assert.ok(/code \{ font-size: max\(\.75rem, \.88em\); \}/.test(css), 'inline code never below 12px');
assert.ok(/\.crumbs a \{ display: inline-flex; align-items: center; min-height: 44px; \}/.test(css), 'breadcrumb links are 44px to a finger');
assert.ok(/@media \(pointer: coarse\) \{[\s\S]*?\.crumbs a \{/.test(css), 'the breadcrumb target is touch-only (nothing moves with a mouse)');
assert.ok(/\.sc-onenet-groups svg \{ width: 20px; height: 20px; \}/.test(css), 'network group glyphs at 20px beside their words');

console.log('help-audit-fixes: code floor 12px, breadcrumbs 44px to a finger, network glyphs 20px');
