import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromMyWhoosh, total, fracAt, stepName, stepWatts, zoneOf, onTarget } from '../src/training/workout.js';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

test('every built-in workout reads', () => {
  for (const d of readdirSync('workouts')) {
    const f = `workouts/${d}/workout.json`;
    if (d.startsWith('_') || !existsSync(f)) continue;
    const w = fromMyWhoosh(JSON.parse(readFileSync(f, 'utf8')));
    assert.ok(w.steps.length > 0 && total(w) > 0, d);
  }
});
test('MyWhoosh steps: steady, ramp, climb, free', () => {
  const w = fromMyWhoosh({ Name: 'T', WorkoutStepsArray: [
    { Time: 300, StepType: 'E_WarmUp', StartPower: 0.5, EndPower: 0.7 },
    { Time: 60, Power: 1.1, Rpm: 95 },
    { Time: 120, IsManualGrade: true, ManualGradeValue: 6 },
    { Time: 30 }] });
  assert.equal(total(w), 510);
  assert.deepEqual(w.steps.map(stepName), ['Warm up', 'Zone 5', 'Climb', 'Free ride']);
  assert.equal(fracAt(w.steps[0], 150), 0.6);
  assert.equal(fracAt(w.steps[0], 999), 0.7);
  assert.equal(fracAt(w.steps[2], 10), null);
  assert.deepEqual(w.steps.map(s => stepWatts(s, 200)), ['100→140 W', '220 W', '6 %', 'free']);
});
test('zones and on-target', () => {
  assert.equal(zoneOf(0.55), 0); assert.equal(zoneOf(0.56), 1); assert.equal(zoneOf(2), 5);
  assert.ok(onTarget(205, 200)); assert.ok(!onTarget(215, 200)); assert.ok(onTarget(309, 300));
});
test('not a workout file', () => { assert.throws(() => fromMyWhoosh({})); });
