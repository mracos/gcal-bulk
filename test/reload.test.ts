import test from 'node:test';
import assert from 'node:assert';
import { extensionAlive, reloadWhenExtensionGoes } from '../utils/reload.ts';

test('the extension is alive while its runtime still has an id', () => {
  assert.strictEqual(
    extensionAlive(() => ({ id: 'abc' })),
    true,
  );
  assert.strictEqual(
    extensionAlive(() => ({})),
    false,
  );
  assert.strictEqual(
    extensionAlive(() => undefined),
    false,
  );
  assert.strictEqual(
    extensionAlive(() => {
      throw new Error('Extension context invalidated.');
    }),
    false,
  );
});

test('the page reloads once, a settle time after the extension goes away', async () => {
  let runtime: { id?: string } | undefined = { id: 'abc' };
  let reloads = 0;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  reloadWhenExtensionGoes(
    () => runtime,
    () => reloads++,
    300,
  );
  await sleep(250);
  const whileAlive = reloads;
  runtime = undefined;
  await sleep(200);
  const beforeSettling = reloads;
  await sleep(500);

  assert.strictEqual(whileAlive, 0);
  assert.strictEqual(beforeSettling, 0);
  assert.strictEqual(reloads, 1);
});
