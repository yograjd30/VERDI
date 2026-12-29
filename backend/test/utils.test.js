const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateCarbon, calculateSaved } = require('../src/utils/carbon');
const { calculateCreditsEarned, generateVoucherCode } = require('../src/utils/credits');
const { originPolicy } = require('../src/utils/originPolicy');

test('5 km walking, bus and car estimates versus car baseline', () => {
  assert.equal(calculateCarbon(5, 'walking'), 0);
  assert.equal(calculateCarbon(5, 'bus'), 445);
  assert.equal(calculateCarbon(5, 'car'), 850);
  assert.equal(calculateSaved(5, 'walking'), 850);
  assert.equal(calculateSaved(5, 'bus'), 405);
  assert.equal(calculateSaved(5, 'car'), 0);
});

test('invalid distance or transport mode does not yield carbon credits', () => {
  for (const fn of [calculateCarbon, calculateSaved]) {
    for (const distance of [-1, NaN, Infinity, '5', null]) {
      assert.throws(() => fn(distance, 'walking'));
    }
    for (const mode of ['unknown', 'constructor', '__proto__']) {
      assert.throws(() => fn(5, mode));
    }
  }
});

test('credits are whole units and never positive for zero or negative savings', () => {
  assert.equal(calculateCreditsEarned(405), 40);
  assert.equal(calculateCreditsEarned(9), 0);
  assert.equal(calculateCreditsEarned(0), 0);
  assert.equal(calculateCreditsEarned(-1), 0);
});

test('voucher generator preserves the documented format', () => {
  for (let i = 0; i < 50; i++) {
    assert.match(generateVoucherCode(), /^VERDI-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  }
});

test('CORS allowlist permits configured origin and blocks lookalikes', () => {
  const policy = originPolicy('https://verdi.example/');
  for (const origin of [undefined, 'https://verdi.example']) {
    policy(origin, (err, allowed) => { assert.ifError(err); assert.equal(allowed, true); });
  }
  for (const origin of ['null', 'https://evil.example', 'http://verdi.example', 'https://verdi.example.evil.example']) {
    policy(origin, (err, allowed) => { assert.equal(err.status, 403); assert.notEqual(allowed, true); });
  }
});
