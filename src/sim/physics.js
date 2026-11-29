// The ride's physics: what the rider's power does to their speed on the road. No three.js, no page: plain numbers.
export const RIDER_KG = 62, BIKE_KG = 9.6, MASS = RIDER_KG + BIKE_KG;   // MASS: what gravity pulls up the hill
export const G = 9.81;
export const CRR = 0.004;                     // rolling resistance
export const DRAG = 0.5 * 1.2 * 0.32;         // half air density × CdA, kg/m
export const BRAKE_FROM = 15;                 // m/s (54 km/h): above this the rider feathers the brakes

// The next speed (m/s) after dt seconds, from the current speed, the power (W) and the road's slope (rise over distance,
// the y of its unit tangent). Descents count half, so speed doesn't run away downhill.
export function nextSpeed(v, power, slope, dt) {
  const s = slope > 0 ? slope : slope * 0.5, brake = v > BRAKE_FROM ? MASS * 0.5 * (v - BRAKE_FROM) : 0;
  const force = power / Math.max(v, 2) - MASS * G * (s + CRR) - DRAG * v * v - brake;
  return Math.max(0.5, v + force / MASS * dt);
}
