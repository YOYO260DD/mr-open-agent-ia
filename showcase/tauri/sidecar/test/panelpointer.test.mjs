// A closed research card must not keep taking pointer hits over bubbles and drawn cards. Run: npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../../jarvis/agent-panel.js', import.meta.url), 'utf8');
const css = src.match(/const css = `([\s\S]*?)`;/)?.[1];
assert.ok(css, 'the research card styles are present');
const closed = css.match(/\.rp \{([^}]+)\}/)?.[1];
const open = css.match(/\.rp\.on \{([^}]+)\}/)?.[1];
const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{ \.rp \{([^}]+)\}/)?.[1];
assert.ok(closed && open && reduced, 'the closed, open and reduced-motion card rules are present');
assert.match(closed, /pointer-events:\s*none\s*;/, 'a closed card lets clicks reach the overlay below it');
assert.match(closed, /visibility:\s*hidden\s*;/, 'a closed card also leaves the accessibility and focus trees');
assert.match(closed, /transition:[^;]*visibility 0s linear \.16s\s*;/, 'closing keeps the fade visible but stops hit testing immediately');
assert.match(open, /pointer-events:\s*auto\s*;/, 'an open card takes its own clicks');
assert.match(open, /visibility:\s*visible\s*;/, 'an open card is visible and accessible');
assert.match(open, /transition-delay:\s*0s\s*;/, 'opening is interactive immediately, without an invisible 160 ms window');
assert.match(reduced, /transition:\s*opacity \.1s linear, visibility 0s linear \.1s\s*;/, 'reduced motion keeps the same non-interactive closed state');
console.log('research card pointer tests: passed');
