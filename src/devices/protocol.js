/* Bluetooth trainer, power meter and heart-rate packets: building commands and reading measurements.
   Pure functions on DataViews and byte arrays, no Bluetooth calls, so they can be tested without a trainer. */
import { CRR, DRAG } from '../sim/physics.js';

export const FTMS = 0x1826, FTMS_POINT = 0x2AD9, FTMS_BIKE = 0x2AD2;   // service, its Control Point, Indoor Bike Data
export const BKOOL = 'f03eee01-4910-473c-be46-960948c2f59c', BKOOL_CMD = 'f03ee002-4910-473c-be46-960948c2f59c', BKOOL_DATA = 'f03ee006-4910-473c-be46-960948c2f59c';
export const OP_CONTROL = 0x00, OP_POWER = 0x05, OP_SIM = 0x11, OP_REPLY = 0x80, OP_OK = 0x01;

// FE-C page 51 (track resistance) as Kinomap sends it to a Bkool: byte 1 is 0x6f rather than the standard 0xff; grade in 0.01 % from −200 %
export const bkoolGrade = g => { const v = Math.round((g + 200) / 0.01); return Uint8Array.from([0x33, 0x6f, 0xff, 0xff, 0xff, v & 255, v >> 8, 0x00]); };
// FE-C page 55: rider in 0.01 kg, bike in 0.05 kg
export const bkoolWeights = (riderKg, bikeKg) => {
  const kg = Math.round(riderKg * 100), bk = Math.round(bikeKg / 0.05);
  return Uint8Array.from([0x37, kg & 255, kg >> 8, 0xff, ((bk & 15) << 4) | 0x08, bk >> 4, 0xff, 0xff]);
};
export const BKOOL_NO_WIND = Uint8Array.from([0x32, 0x6f, 0xff, 0xff, 0xff, 0x00, 0x7f, 0x64]);   // FE-C page 50
// Bkool's own data, every 2 s: bytes 2-3 the trainer's speed in 0.01 km/h, byte 4 cadence in rpm
export const bkoolData = d => d.byteLength < 5 ? null : { cadence: d.getUint8(4), speed: d.getUint16(2, true) / 100 / 3.6 };

// FTMS Set Target Power, sint16 watts
export const ftmsTargetPower = w => Uint8Array.from([OP_POWER, w & 255, (w >> 8) & 255]);
// FTMS Indoor Bike Simulation Parameters: wind, gradient, rolling resistance and drag, matching the ride's own physics.
// (FTMS has no rider weight here; the trainer uses the weight set in its own app.)
export function simParams(gradePct) {
  const d = new DataView(new ArrayBuffer(7));
  d.setUint8(0, OP_SIM);
  d.setInt16(1, 0, true);                                   // wind speed, 0.001 m/s
  d.setInt16(3, Math.round(gradePct * 100), true);          // gradient, 0.01 %
  d.setUint8(5, Math.round(CRR / 0.0001));                  // rolling resistance, 0.0001
  d.setUint8(6, Math.round(DRAG / 0.01));                   // drag (half rho CdA), 0.01 kg/m
  return d;
}
// is this Control Point message the trainer's answer to opcode op? true: accepted, false: refused, null: not an answer to it
export const ftmsReply = (d, op) => d.byteLength < 3 || d.getUint8(0) !== OP_REPLY || d.getUint8(1) !== op ? null : d.getUint8(2) === OP_OK;

// Indoor Bike Data: flags, then only the fields the flags say are present, in this order
export function ftmsPower(d) {
  if (d.byteLength < 2) return null;
  const f = d.getUint16(0, true);
  if (!(f & 0x40)) return null;                                     // no instantaneous power in this message
  let o = 2;
  if (!(f & 0x01)) o += 2;                                          // instantaneous speed (present when bit 0 is clear)
  for (const [bit, size] of [[0x02, 2], [0x04, 2], [0x08, 2], [0x10, 3], [0x20, 2]]) if (f & bit) o += size;   // avg speed, cadence, avg cadence, distance, resistance
  return o + 2 <= d.byteLength ? d.getInt16(o, true) : null;
}
export function ftmsCadence(d) {                                     // rpm, or null if the message has none
  if (d.byteLength < 2) return null;
  const f = d.getUint16(0, true);
  if (!(f & 0x04)) return null;
  const o = 2 + (f & 0x01 ? 0 : 2) + (f & 0x02 ? 2 : 0);              // after instantaneous and average speed
  return o + 2 <= d.byteLength ? d.getUint16(o, true) / 2 : null;     // 0.5 rpm units
}

// Cycling Power Measurement: power is bytes 2-3
export const cpsPower = d => d.getInt16(2, true);
// Cadence from Cycling Power: a crank revolution count and the time of the last one, so cadence comes from the change
// between messages. crank ({ revs: null, time: 0, at: 0 }) carries that between calls. Returns { rpm }, { stopped: true }
// after 3 s without a pedal stroke, or null.
export function cpsCadence(d, crank, now) {
  const f = d.getUint16(0, true);
  if (!(f & 0x20)) return null;                                      // no crank revolution data
  let o = 4;
  if (f & 0x01) o += 1; if (f & 0x04) o += 2; if (f & 0x10) o += 6;   // pedal balance, torque, wheel revolutions come first
  if (o + 4 > d.byteLength) return null;
  const revs = d.getUint16(o, true), time = d.getUint16(o + 2, true);
  let out = null;
  if (crank.revs !== null) {
    const dr = (revs - crank.revs + 65536) % 65536, dt = ((time - crank.time + 65536) % 65536) / 1024;
    if (dr > 0 && dr < 50 && dt > 0) out = { rpm: dr / dt * 60 };
    else if (now - crank.at > 3000) out = { stopped: true };
  }
  if (crank.revs === null || revs !== crank.revs) Object.assign(crank, { revs, time, at: now });
  return out;
}

// Heart Rate Measurement: flags, then the rate as one byte, or two when bit 0 is set. bpm, or null for a bad reading.
export function hrBpm(d) {
  if (d.byteLength < 2) return null;
  const bpm = d.getUint8(0) & 1 ? (d.byteLength >= 3 ? d.getUint16(1, true) : 0) : d.getUint8(1);
  return bpm > 0 && bpm < 250 ? bpm : null;
}
