/* Workouts: power targets step by step, read from MyWhoosh workout files. Pure: no page, no trainer.
   Each step holds a power (a fraction of FTP), ramps between two, sets a gradient, or is free riding. */


export const ZONES = [[0.55, '#aeb8c2'], [0.75, '#2d91d2'], [0.90, '#4cbd78'], [1.05, '#f5c933'], [1.20, '#f26b3a'], [99, '#c8201e']];
export const zoneOf = f => ZONES.findIndex(z => f <= z[0] + 1e-6);

export function fromMyWhoosh(j) {
  const a = j && j.WorkoutStepsArray;
  if (!Array.isArray(a) || !a.length) throw new Error('no WorkoutStepsArray');
  return { name: String(j.Name || 'Workout').slice(0, 80), steps: a.map(s => {
    const dur = Math.max(1, +s.Time || 0), rpm = +s.Rpm || 0;
    const kind = s.StepType === 'E_WarmUp' ? 'Warm up' : s.StepType === 'E_CoolDown' ? 'Cool down' : undefined;
    if (s.IsManualGrade) return { dur, rpm, kind: 'Climb', grade: +s.ManualGradeValue || 0 };
    if (+s.Power > 0) return { dur, rpm, kind, from: +s.Power, to: +s.Power };
    if (+s.StartPower > 0 || +s.EndPower > 0) return { dur, rpm, kind, from: +s.StartPower || 0, to: +s.EndPower || 0 };
    return { dur, rpm, kind: 'Free ride' };
  }) };
}
export const total = w => w.steps.reduce((a, s) => a + s.dur, 0);
// the share of FTP a step asks for, t seconds into it (ramps move from `from` to `to`); null for a step with no power target
export const fracAt = (s, t) => !s || s.from == null ? null : s.from + (s.to - s.from) * Math.min(1, t / s.dur);
export const stepName = s => s.kind || (s.from == null ? 'Free ride' : 'Zone ' + (zoneOf((s.from + s.to) / 2) + 1));
export const stepWatts = (s, ftp) => s.from == null ? (s.grade != null ? s.grade + ' %' : 'free') : s.from === s.to ? Math.round(s.from * ftp) + ' W' : Math.round(s.from * ftp) + '→' + Math.round(s.to * ftp) + ' W';
// on target: within 5 %, or 10 W
export const onTarget = (watts, target) => Math.abs(watts - target) <= Math.max(10, target * 0.05);
