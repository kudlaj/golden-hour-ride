import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextSpeed, MASS, G, CRR, DRAG } from '../src/sim/physics.js';

// run the physics until the speed settles
const settle = (power, slope) => { let v = 6; for (let i = 0; i < 20000; i++) v = nextSpeed(v, power, slope, 0.05); return v; };

test('on the flat, power balances rolling and air drag', () => {
  const v = settle(200, 0);
  assert.ok(Math.abs(200 / v - (MASS * G * CRR + DRAG * v * v)) < 0.5);
  assert.ok(v * 3.6 > 30 && v * 3.6 < 40, `${v * 3.6} km/h`);
});
test('a climb is slower than the flat, more power is faster', () => {
  assert.ok(settle(200, 0.08) < settle(200, 0));
  assert.ok(settle(300, 0.05) > settle(200, 0.05));
});
test('descents count half and the brakes cap the speed', () => {
  const v = settle(0, -0.15);
  assert.ok(v * 3.6 < 70, `${v * 3.6} km/h`);
});
test('the speed never drops below 0.5 m/s', () => {
  assert.equal(nextSpeed(0.5, 0, 0.2, 1), 0.5);
});
