import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bkoolGrade, bkoolWeights, bkoolData, simParams, ftmsTargetPower, ftmsReply, ftmsPower, ftmsCadence, cpsCadence, hrBpm } from '../src/devices/protocol.js';

const dv = bytes => new DataView(Uint8Array.from(bytes).buffer);

test('Bkool gradient: FE-C page 51, 0.01 % from -200 %', () => {
  assert.deepEqual([...bkoolGrade(0)], [0x33, 0x6f, 0xff, 0xff, 0xff, 0x20, 0x4e, 0x00]);   // 20000
  const b = bkoolGrade(5.5); assert.equal(b[5] | (b[6] << 8), 20550);
});
test('Bkool weights: page 55', () => {
  const b = bkoolWeights(62, 9.6);
  assert.equal(b[0], 0x37); assert.equal(b[1] | (b[2] << 8), 6200);
  assert.equal((b[4] >> 4) | (b[5] << 4), 192);                                              // 9.6 kg / 0.05
});
test('Bkool data: speed in 0.01 km/h, cadence in byte 4', () => {
  assert.deepEqual(bkoolData(dv([0, 0, 0xc4, 0x09, 90])), { cadence: 90, speed: 25 / 3.6 });
  assert.equal(bkoolData(dv([0, 0, 0])), null);
});
test('FTMS commands', () => {
  assert.deepEqual([...ftmsTargetPower(250)], [0x05, 250, 0]);
  const d = simParams(-3.25);
  assert.equal(d.getUint8(0), 0x11); assert.equal(d.getInt16(3, true), -325); assert.equal(d.getUint8(5), 40); assert.equal(d.getUint8(6), 19);
  assert.equal(ftmsReply(dv([0x80, 0x00, 0x01]), 0x00), true);
  assert.equal(ftmsReply(dv([0x80, 0x00, 0x03]), 0x00), false);
  assert.equal(ftmsReply(dv([0x80, 0x11, 0x01]), 0x00), null);
});
test('FTMS Indoor Bike Data: power and cadence after the fields the flags announce', () => {
  // flags 0x44: speed present (bit 0 clear), cadence (0x04), power (0x40) → speed, cadence, power
  const d = dv([0x44, 0x00, 0x10, 0x27, 0xb4, 0x00, 0xfa, 0x00]);
  assert.equal(ftmsCadence(d), 90); assert.equal(ftmsPower(d), 250);
  assert.equal(ftmsPower(dv([0x00, 0x00, 0, 0])), null);
});
test('Cycling Power cadence from crank revolutions', () => {
  const crank = { revs: null, time: 0, at: 0 };
  const msg = (revs, time) => dv([0x20, 0x00, 0, 0, revs & 255, revs >> 8, time & 255, time >> 8]);
  assert.equal(cpsCadence(msg(10, 1024), crank, 0), null);                                  // first message: nothing to compare yet
  assert.deepEqual(cpsCadence(msg(11, 1024 + 683), crank, 700), { rpm: 1 / (683 / 1024) * 60 });
  assert.equal(cpsCadence(msg(11, 1024 + 683), crank, 2000), null);                         // no new stroke, not yet 3 s
  assert.deepEqual(cpsCadence(msg(11, 1024 + 683), crank, 4000), { stopped: true });
});
test('heart rate: 8- and 16-bit', () => {
  assert.equal(hrBpm(dv([0x00, 72])), 72);
  assert.equal(hrBpm(dv([0x01, 0x2c, 0x01])), null);                                        // 300: not a heart rate
  assert.equal(hrBpm(dv([0x01, 150, 0])), 150);
  assert.equal(hrBpm(dv([0x00])), null);
});
