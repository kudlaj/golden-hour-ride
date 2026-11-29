import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mmss, esc, smooth } from '../src/util/math.js';
import { fbm, ridged } from '../src/util/noise.js';

test('mmss', () => { assert.equal(mmss(0), '0:00'); assert.equal(mmss(75), '1:15'); assert.equal(mmss(3725), '1:02:05'); assert.equal(mmss(-3), '0:00'); });
test('esc', () => { assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;'); });
test('smooth', () => { assert.equal(smooth(0, 1, -1), 0); assert.equal(smooth(0, 1, 0.5), 0.5); assert.equal(smooth(0, 1, 2), 1); });
test('noise stays in range and repeats', () => {
  for (let i = 0; i < 200; i++) { const v = fbm(i * 0.37, i * 0.71); assert.ok(v >= 0 && v < 1); assert.ok(ridged(i, -i) >= 0); }
  assert.equal(fbm(3.3, 4.4), fbm(3.3, 4.4));
});
