import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { RELOADING } from '../utils/reload.ts';

// public/popup.js is copied into the extension untouched, so it cannot import
// the message name; this keeps its copy in step with the content script's.
test('the popup sends the same reload message the content script listens for', () => {
  const popup = readFileSync(new URL('../public/popup.js', import.meta.url), 'utf8');

  assert.match(popup, new RegExp(`const RELOADING = '${RELOADING}';`));
});
