import test from 'node:test';
import assert from 'node:assert';
import { EMBED_KEY, pickKey, readPageContext, readSapisid, sapisidHash } from '../utils/session.ts';

// Real keys are AIza plus 35 characters.
const PAGE_KEY = 'AIzaFAKEfakeFAKEfakeFAKEfakeFAKEfake001';
const OTHER_KEY = 'AIzaFAKEfakeFAKEfakeFAKEfakeFAKEfake002';

test('sapisidHash signs "<ts> <SAPISID> <origin>" with SHA-1', async () => {
  // printf '1700000000 abc/DEF-123 https://calendar.google.com' | shasum -a 1
  const expected = 'SAPISIDHASH 1700000000_91228338249b28754288b30795bd34779b1de244';

  assert.strictEqual(
    await sapisidHash('abc/DEF-123', 'https://calendar.google.com', 1700000000),
    expected,
  );
});

test('readSapisid takes SAPISID, falling back to the secure variant', () => {
  assert.strictEqual(readSapisid('NID=1; SAPISID=abc/DEF; OTHER=2'), 'abc/DEF');
  assert.strictEqual(readSapisid('__Secure-3PAPISID=xyz; NID=1'), 'xyz');
  assert.strictEqual(readSapisid('NID=1; HSID=2'), undefined);
});

test('readPageContext finds the user, build label and every key on the page', () => {
  const html = `<script>window.WIZ_global_data = {"CTox0e":"100000000000000000001"};</script>
    <script>[["x","calendar.web_20261106.05_p0"],["${PAGE_KEY}","${OTHER_KEY}","${PAGE_KEY}"]]</script>`;

  const ctx = readPageContext(html);

  assert.deepStrictEqual(ctx, {
    userId: '100000000000000000001',
    buildLabel: 'calendar.web_20261106.05_p0',
    keyCandidates: [PAGE_KEY, OTHER_KEY, EMBED_KEY],
  });
});

test('readPageContext fails loudly when the page shape changed', () => {
  assert.throws(() => readPageContext('calendar.web_1'), /user id not found/);
  assert.throws(() => readPageContext('{"CTox0e":"1"}'), /build label not found/);
});

test('pickKey returns the first key the API accepts', async () => {
  const tried: string[] = [];

  const key = await pickKey([OTHER_KEY, PAGE_KEY, EMBED_KEY], async (k) => {
    tried.push(k);
    return k === PAGE_KEY;
  });

  assert.strictEqual(key, PAGE_KEY);
  assert.deepStrictEqual(tried, [OTHER_KEY, PAGE_KEY]);
  await assert.rejects(
    pickKey([OTHER_KEY], async () => false),
    /None of the 1 API keys/,
  );
});
