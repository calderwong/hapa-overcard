import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { OVERCARD_LAYERS, OVERCARD_LAYER_CSS_VARIABLES, overcardLayer } from '../dist/react/index.js';

test('named Overcard layers are strictly ordered below critical prompts', () => {
  const names = ['content', 'header', 'routeOverlay', 'floatingUtility', 'handDisclosure', 'toast', 'modal', 'criticalPrompt'];
  const values = names.map((name) => overcardLayer(name));
  assert.deepEqual(values, [...values].sort((left, right) => left - right));
  assert.equal(new Set(values).size, names.length);
  assert.ok(OVERCARD_LAYERS.floatingUtility < OVERCARD_LAYERS.modal);
});

test('CSS consumes shared layer variables and docked Hand is normal Header flow', async () => {
  const css = await readFile(new URL('../src/styles/overcard.css', import.meta.url), 'utf8');
  for (const [name, variable] of Object.entries(OVERCARD_LAYER_CSS_VARIABLES)) {
    assert.match(css, new RegExp(`${variable}:\\s*${OVERCARD_LAYERS[name]}`));
  }
  assert.match(css, /\.hapa-overcard-hand\.is-docked\s*\{[^}]*position:\s*relative[^}]*layer-header/s);
  assert.match(css, /\.hapa-overcard-hand\.is-floating\s*\{[^}]*position:\s*fixed[^}]*layer-floating-utility/s);
  assert.doesNotMatch(css, /z-index:\s*(?:9999|10000|214748)/);
});
