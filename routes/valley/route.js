/* The invented valley: a loop of road round a valley floor, under mountains that open toward the low sun.
   ?theme=christmas puts it under snow at dusk, with lit chalets, smoking chimneys and fairy lights in the pines.

   A route is one folder in routes/ with a route.js like this one; README.md explains what each part does.
   A plain script, not a module, so that the page still works when opened straight from disk. */
window.RIDE_ROUTES.valley = {
  name: 'the valley',
  short: 'Valley',                    // on the Course button and in the ride log
  loading: 'Building the valley…',
  start: 0,                           // metres along the road where the ride begins

  themes: {
    // ?theme=christmas: the last low sun, a blue sky closing in, snow on the ground and falling.
    christmas: {
      sun: { elev: 4.5, az: -24 }, sky: { turbidity: 5, rayleigh: 3.2 }, hemi: [0xa6b4ea, 0x9aa2b6],
      snow: true, grass: false,
      weathers: ['snow', 'golden', 'overcast', 'rain', 'mist'], weather: 'snow',
      scenePlan: [['snow', 280], ['mist', 100], ['snow', 180], ['golden', 95]],
    },
  },

  road() {                            // a wobbly ring about 3 km round, rising and falling gently
    const pts = [];
    for (let i = 0; i < 22; i++) {
      const a = i / 22 * Math.PI * 2;
      const r = 430 + 110 * Math.sin(a * 3 + 0.6) + 60 * Math.sin(a * 5 + 2.1);
      pts.push([Math.cos(a) * r, 40 + 16 * Math.sin(a * 2 + 1) + 4 * Math.sin(a * 5), Math.sin(a) * r]);
    }
    return pts;
  },

  terrain({ fbm, ridged, smooth, sunFlat }) {
    return {
      size: 3200, cells: 400,
      blend: [9, 62],                 // the ground meets the road this many metres out
      height(x, z) {
        const r = Math.hypot(x, z) || 1;
        let h = 40 + (fbm(x / 300 + 5, z / 300 + 9) - 0.5) * 110 + (fbm(x / 60, z / 60, 4) - 0.5) * 14;
        const gap = smooth(0.55, 0.95, (x * sunFlat.x + z * sunFlat.z) / r);   // valley opens toward the sun
        h += (ridged(x / 120 + 7, z / 120 + 3, 3) - 0.25) * 14;                     // knolls and hollows on the near hills
        const mtn = smooth(720, 1500, r) * (1 - 0.92 * gap);
        h += mtn * (90 + fbm(x / 420 + 40, z / 420, 5) * 400 + ridged(x / 300 + 11, z / 300 + 5) * 300 + ridged(x / 75, z / 75, 3) * 55);
        return h;
      },
      shadowBake: (x, z) => smooth(450, 650, Math.hypot(x, z)),     // the road stays near the middle: bake ridge shadows out on the mountains
    };
  },

  scenery(ctx) {
    const { THREE, V3, scene, rnd, fbm, canvas2d, meshH, nearRoad, P, T, R, N, TS, MAX_ANISO, uTime, uPx, lights, built } = ctx;
    const christmas = ctx.theme === 'christmas';

    /* ---------- Christmas: chalets with lit windows, snow on the roof and smoke from the chimney ---------- */
    const chalets = [], XL_COLS = [[1, 0.62, 0.25], [1, 0.12, 0.08], [0.15, 0.9, 0.25], [0.2, 0.4, 1], [1, 0.75, 0.1]];
    if (christmas) {
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new V3(0, 1, 0), sc = new V3(), ps = new V3();
      const [wc, wg] = canvas2d(256, 128), [ec, eg] = canvas2d(256, 128);
      wg.fillStyle = '#3d2a1c'; wg.fillRect(0, 0, 256, 128);
      for (let y = 0; y < 128; y += 9) { wg.fillStyle = `rgba(${20 + rnd() * 30 | 0},${12 + rnd() * 16 | 0},8,0.55)`; wg.fillRect(0, y, 256, 1.5); wg.fillStyle = `rgba(110,78,48,${rnd() * 0.25})`; wg.fillRect(0, y + 2, 256, 6); }
      wg.fillStyle = '#8d8a84'; wg.fillRect(0, 100, 256, 28);                       // stone footing
      for (let i = 0; i < 260; i++) { const l = 110 + rnd() * 60 | 0; wg.fillStyle = `rgba(${l},${l},${l + 4},0.6)`; wg.fillRect(rnd() * 256, 100 + rnd() * 28, 5 + rnd() * 9, 3 + rnd() * 5); }
      eg.fillStyle = '#000'; eg.fillRect(0, 0, 256, 128);
      for (const x of [44, 128, 212]) {
        wg.fillStyle = '#e9e2d0'; wg.fillRect(x - 21, 34, 42, 46); wg.fillStyle = '#f6c877'; wg.fillRect(x - 17, 38, 34, 38);
        wg.fillStyle = '#e9e2d0'; wg.fillRect(x - 1, 38, 2, 38); wg.fillRect(x - 17, 56, 34, 2);
        wg.fillStyle = '#dfe6f2'; wg.fillRect(x - 24, 80, 48, 5);                   // snow on the sill
        const gr = eg.createRadialGradient(x, 60, 2, x, 57, 30); gr.addColorStop(0, '#ffd28a'); gr.addColorStop(1, '#c9781e');
        eg.fillStyle = gr; eg.fillRect(x - 17, 38, 34, 38); eg.fillStyle = '#000'; eg.fillRect(x - 1, 38, 2, 38); eg.fillRect(x - 17, 56, 34, 2);
      }
      const tex = c => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = MAX_ANISO; return t; };
      const wallMat = new THREE.MeshStandardMaterial({ map: tex(wc), emissiveMap: tex(ec), emissive: 0xffffff, emissiveIntensity: 7, roughness: 0.95 });
      const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
      // a gable roof with deep eaves: two snowy slopes, and the timber gable ends under them
      const rp = [], rc = [], snowC = [0.74, 0.78, 0.86], wood = [0.2, 0.13, 0.08], tri = (a, b, c, col) => { rp.push(...a, ...b, ...c); rc.push(...col, ...col, ...col); };
      const E = 0.62, O = 0.58, RY = 1;                   // eave reach, gable overhang, ridge height (all scaled per chalet)
      for (const sgn of [-1, 1]) {
        const e1 = [-O, 0, sgn * E], e2 = [O, 0, sgn * E], r1 = [-O, RY, 0], r2 = [O, RY, 0];
        sgn < 0 ? (tri(e1, r1, r2, snowC), tri(e1, r2, e2, snowC)) : (tri(e1, r2, r1, snowC), tri(e1, e2, r2, snowC));
        const gx = sgn * 0.5; tri([gx, 0, -0.5], [gx, 0, 0.5], [gx, 0.8, 0], wood); tri([gx, 0, 0.5], [gx, 0, -0.5], [gx, 0.8, 0], wood);
      }
      const roofGeo = new THREE.BufferGeometry();
      roofGeo.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3)); roofGeo.setAttribute('color', new THREE.Float32BufferAttribute(rc, 3));
      roofGeo.computeVertexNormals();
      const WANT = 14, walls = new THREE.InstancedMesh(box, wallMat, WANT), roofs = new THREE.InstancedMesh(roofGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide }), WANT);
      const stacks = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ color: 0x77726b, roughness: 1 }), WANT), smokeAt = [];
      let n = 0;
      for (let k = 0; k < WANT * 6 && n < WANT; k++) {
        const i = Math.floor(((k + 0.2 + rnd() * 0.6) / (WANT * 6)) * N) % N, side = rnd() < 0.5 ? -1 : 1, d = 21 + rnd() * 17;
        const x = P[i].x + R[i].x * side * d, z = P[i].z + R[i].z * side * d, y = meshH(x, z);
        if (Math.abs(y - P[i].y) > 8 || chalets.some(c => (c[0] - x) ** 2 + (c[1] - z) ** 2 < 140 * 140)) continue;
        const slope = Math.hypot(meshH(x + 5, z) - meshH(x - 5, z), meshH(x, z + 5) - meshH(x, z - 5)) / 10;
        if (slope > 0.4) continue;
        const w = 9 + rnd() * 4, dp = 6.5 + rnd() * 2, h = 3.9 + rnd() * 0.8, a = Math.atan2(-T[i].z, T[i].x), lo = y - slope * 6 - 0.3;
        q.setFromAxisAngle(up, a);
        walls.setMatrixAt(n, m4.compose(ps.set(x, lo, z), q, sc.set(w, h + (y - lo), dp)));
        const top = y + h, rh = dp * 0.36;
        roofs.setMatrixAt(n, m4.compose(ps.set(x, top, z), q, sc.set(w, rh, dp)));
        const ca = Math.cos(a), sa = Math.sin(a), cx = x + ca * w * 0.25, cz = z - sa * w * 0.25;
        stacks.setMatrixAt(n, m4.compose(ps.set(cx, top + rh * 0.45, cz), q, sc.set(0.8, rh * 0.9 + 0.5, 0.8)));
        smokeAt.push([cx, top + rh * 1.35 + 0.5, cz]);
        for (const sgn of [-1, 1]) for (let t = 0; t <= 1.001; t += 1 / 26) {       // a string of warm lights under each eave
          const lx = (t - 0.5) * w * 1.14, lz = sgn * dp * 0.6;
          lights.p.push(x + ca * lx + sa * lz, top + 0.02 - 0.12 * Math.sin(t * Math.PI * 6) ** 2, z - sa * lx + ca * lz); lights.c.push(...XL_COLS[0]);
        }
        chalets.push([x, z]); n++;
      }
      walls.count = roofs.count = stacks.count = n;
      if (false) {   // (off: the strings looked odd) strings of bulbs on poles down both sides of the road: through every hamlet, and on a few stretches between
        const STEP = 8, posts = [], lit = i => chalets.some(c => (c[0] - P[i].x) ** 2 + (c[1] - P[i].z) ** 2 < 230 * 230) || fbm(i / 150 + 31, 4.2, 2) > 0.5;
        const top = (i, side) => { const d = 5.1, x = P[i].x + R[i].x * side * d, z = P[i].z + R[i].z * side * d; return [x, P[i].y - 0.35 + 4.3, z]; };
        for (let i = 0; i + STEP <= N; i += STEP) {
          if (!lit(i)) continue;
          const many = fbm(i / 400 + 9, 1.7, 2) > 0.52;
          for (const side of [-1, 1]) {
            const a = top(i, side), b = top((i + STEP) % N, side);
            posts.push(a);
            for (let k = 0; k < 18; k++) {
              const t = (k + 0.5) / 18;
              lights.p.push(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - 0.55 * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t);
              lights.c.push(...(many ? XL_COLS[1 + (k % 4)] : XL_COLS[0]));
            }
          }
        }
        const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.045, 0.07, 4.5, 6).translate(0, -2.25, 0), new THREE.MeshStandardMaterial({ color: 0x2a221c, roughness: 1 }), posts.length);
        posts.forEach((p, k) => poles.setMatrixAt(k, m4.makeTranslation(p[0], p[1] + 0.05, p[2])));
        poles.castShadow = true; poles.frustumCulled = false; scene.add(poles); built.poles = posts.length;
      }
      for (const m of [walls, roofs, stacks]) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; scene.add(m); }
      const PUFFS = 26, sp = new Float32Array(n * PUFFS * 3), ph = new Float32Array(n * PUFFS);
      smokeAt.forEach((p, k) => { for (let i = 0; i < PUFFS; i++) { sp.set(p, (k * PUFFS + i) * 3); ph[k * PUFFS + i] = rnd(); } });
      const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3)); sg.setAttribute('aPh', new THREE.BufferAttribute(ph, 1));
      const smoke = new THREE.Points(sg, new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, uniforms: { uTime, uPx, uCol: { value: new V3(0.5, 0.52, 0.6) } },
        vertexShader: `uniform float uTime, uPx; attribute float aPh; varying float vA;
          void main(){
            float age = fract(uTime * 0.07 + aPh);
            vec3 p = position + vec3(1.6, 0., 0.9) * age * 9. + vec3(sin(aPh * 40. + age * 5.) * 0.8 * age, age * 9. + age * age * 5., cos(aPh * 31. + age * 4.) * 0.8 * age);
            vec4 mv = viewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv;
            gl_PointSize = (0.7 + age * 4.5) * uPx / -mv.z;
            vA = smoothstep(0., 0.1, age) * (1. - age) * 0.35;
          }`,
        fragmentShader: 'uniform vec3 uCol; varying float vA; void main(){ float r = length(gl_PointCoord - 0.5); gl_FragColor = vec4(uCol, smoothstep(0.5, 0.1, r) * vA); }'
      }));
      smoke.frustumCulled = false; smoke.renderOrder = 3; scene.add(smoke);
      built.chalets = n;
    }

    /* ---------- pine woods on the hills, and a few pines along the road ---------- */
    const pine = ctx.trees.pine({ snow: christmas });
    const spots = [];
    for (let n = 0; n < 70000 && spots.length < 7000; n++) {
      const x = (rnd() - 0.5) * TS * 0.78, z = (rnd() - 0.5) * TS * 0.78, nr = nearRoad(x, z), d = nr ? nr.d : 999;
      if (d < 11) continue;
      if (chalets.some(c => (c[0] - x) ** 2 + (c[1] - z) ** 2 < 170)) continue;
      const forest = fbm(x / 140 + 3, z / 140 + 7, 3);
      if (!(forest > 0.53 || (d < 55 && rnd() < (christmas ? 0.42 : 0.1)))) continue;
      const y = meshH(x, z);
      if (y > 240) continue;                                       // the tree line
      spots.push([x, y, z]);
    }
    ctx.trees.plant(pine, spots, christmas && ((x, y, z, s, sc) => {
      if (lights.p.length >= 110000 * 3) return;                   // fairy lights wound round the trees beside the road
      const nr = nearRoad(x, z);
      if (nr && nr.d < 70 && (nr.d < 45 || rnd() < 0.6)) {
        const many = rnd() < 0.4, a0 = rnd() * 6.283, w = s * (sc.x + sc.z) / (2 * s);
        for (let k = 0; k < 96; k++) {
          const t = (k + rnd() * 0.6) / 96, rad = (2.9 * Math.pow(1 - t, 0.85) + 0.4) * 0.74 * w, a = a0 + t * 58;
          lights.p.push(x + Math.cos(a) * rad, y - 0.3 + (2.0 + t * 8.6) * s - 0.25 * rad, z + Math.sin(a) * rad);
          lights.c.push(...(many ? XL_COLS[rnd() * XL_COLS.length | 0] : XL_COLS[0]));
        }
      }
    }));
  },
};
