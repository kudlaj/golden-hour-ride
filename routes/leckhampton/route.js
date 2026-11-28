/* The Leckhampton Hill loop: a real 11.9 km road and its ground, built from Environment Agency lidar and OpenStreetMap,
   dressed as the 19th-century hill: sheep on the high ground, hay stooks in the vale, broadleaf woods, hedges and
   dry-stone walls, and smoke from the quarry workings on the scarp.

   data.js  the road line, the terrain heights and the quarry; written by tools/build_leckhampton.py
   osm.js   buildings, woods, single trees, hedges and walls; written by tools/build_leckhampton_osm.py (optional)

   A route is one folder in routes/ with a route.js like this one; README.md explains what each part does.
   A plain script, not a module, so that the page still works when opened straight from disk. */
(() => {
  let real = null;                      // the course data, once loaded
  const DATA = 3;                       // bump when data.js or osm.js change, so browsers don't reuse an old copy

  function demH(x, z) {                 // the real ground under a point
    const g = real.cells, w = g + 1, f = v => Math.min(g - 1e-6, Math.max(0, (v + real.size / 2) / (real.size / g)));
    const fx = f(x), fz = f(z), ix = Math.floor(fx), iz = Math.floor(fz), u = fx - ix, v = fz - iz, h = real.h;
    return (h[iz * w + ix] * (1 - u) + h[iz * w + ix + 1] * u) * (1 - v) + (h[(iz + 1) * w + ix] * (1 - u) + h[(iz + 1) * w + ix + 1] * u) * v;
  }

  window.RIDE_ROUTES.leckhampton = {
    name: 'Leckhampton Hill',
    short: 'Leckhampton',
    loading: 'Building Leckhampton Hill…',
    start: 850,                         // begin on the lane about 150 m below where the hill steepens, not out in the vale

    async load(ctx) {
      await ctx.addScript(`${ctx.dir}data.js?v=${DATA}`);
      await ctx.addScript(`${ctx.dir}osm.js?v=${DATA}`).catch(() => {});        // buildings, woods and hedges are optional
      real = window.RIDE_COURSES.leckhampton;
      real.osm = real.osm || { buildings: [], trees: [], lines: [], woods: '', credit: '' };
      const wb = Uint8Array.from(atob(real.osm.woods), c => c.charCodeAt(0));
      real.wood = (x, z) => {                 // is this spot mapped as woodland?
        const g = real.cells, ix = Math.round((x + real.size / 2) / (real.size / g)), iz = Math.round((z + real.size / 2) / (real.size / g));
        if (ix < 0 || iz < 0 || ix > g || iz > g) return false;
        const i = iz * (g + 1) + ix; return ((wb[i >> 3] >> (i & 7)) & 1) === 1;
      };
      const raw = Uint8Array.from(atob(real.dem), c => c.charCodeAt(0)), q = new Uint16Array(raw.buffer);
      real.h = Float32Array.from(q, v => real.demMin + v / 65535 * (real.demMax - real.demMin));     // surveyed ground heights, metres
      this.credit = real.credit + ' ' + real.osm.credit;
    },

    road: () => real.road,

    terrain: ({ smooth, nearRoad }) => ({
      size: real.size, cells: real.cells,
      blend: [6, 34],                   // a real hillside keeps its shape closer to the road
      height: demH,
      shadowBake(x, z) {                // the road goes everywhere: bake wherever the live shadows can't reach
        const nr = nearRoad(x, z); return smooth(120, 220, nr ? nr.d : 999);
      },
    }),

    scenery(ctx) {
      const { THREE, V3, scene, rnd, canvas2d, meshH, nearRoad, mergeGeometries, P, T, R, N, TS, MAX_ANISO, uTime, uPx, uCloudHaze, built } = ctx;
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new V3(0, 1, 0), sc = new V3(), ps = new V3(), col = new THREE.Color();

      /* ---------- 19th-century touches: sheep on the hill, hay stooks in the vale ---------- */
      {
        let patches = 0;                    // ground marked as grazed short or cut to stubble
        const placed = [];
        const open = (x, z) => Math.abs(x) < TS / 2 - 60 && Math.abs(z) < TS / 2 - 60 && !real.wood(x, z);
        const slopeAt = (x, z) => Math.hypot(demH(x + 10, z) - demH(x - 10, z), demH(x, z + 10) - demH(x, z - 10)) / 20;
        const roadGap = (x, z) => { const nr = nearRoad(x, z); return nr ? nr.d : 999; };
        const paint = (g, r, gg, b) => { const n = g.attributes.position.count, c = new Float32Array(n * 3); for (let i = 0; i < n; i++) c.set([r, gg, b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g; };
        const place = (geo, mat, spots, fn) => {
          const m = new THREE.InstancedMesh(geo, mat, spots.length);
          spots.forEach(([x, z], i) => { fn(x, z); m.setMatrixAt(i, m4.compose(ps, q, sc)); m.setColorAt(i, col); });
          m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; scene.add(m);
        };

        // flocks on the high ground
        const sheep = [];
        for (let n = 0; n < 5000 && placed.length < 46; n++) {
          const i = Math.floor(rnd() * N);
          if (P[i].y < 175) continue;
          const off = (rnd() < 0.5 ? -1 : 1) * (30 + rnd() * 65), x = P[i].x + R[i].x * off, z = P[i].z + R[i].z * off;
          if (!open(x, z) || roadGap(x, z) < 24 || slopeAt(x, z) > 0.3 || placed.some(s => Math.hypot(s.x - x, s.z - z) < 70)) continue;
          placed.push({ x, z }); ctx.stamp(x, z, 48, 0.36); patches++;
          for (let k = 0, c = 6 + rnd() * 9; k < c; k++) {
            const a = rnd() * 6.283, r = Math.sqrt(rnd()) * 24, sx = x + Math.cos(a) * r, sz = z + Math.sin(a) * r;
            if (roadGap(sx, sz) > 10 && !real.wood(sx, sz)) sheep.push([sx, sz]);
          }
        }
        const flocks = patches;
        const sheepGeo = headY => mergeGeometries([
          paint(new THREE.SphereGeometry(0.5, 9, 7).scale(1.12, 0.76, 0.7).translate(0, 0.74, 0), 0.82, 0.78, 0.69),
          paint(new THREE.BoxGeometry(0.3, 0.24, 0.22).translate(0.66, headY, 0), 0.1, 0.09, 0.08),
          ...[[0.32, 0.19], [0.32, -0.19], [-0.32, 0.19], [-0.32, -0.19]].map(([x, z]) => paint(new THREE.BoxGeometry(0.08, 0.44, 0.08).translate(x, 0.22, z), 0.1, 0.09, 0.08))]);
        const woolMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
        const stand = (x, z) => { ps.set(x, meshH(x, z), z); q.setFromAxisAngle(up, rnd() * 6.283); const k = 1.1 + rnd() * 0.35; sc.set(k, k, k); col.setScalar(0.85 + rnd() * 0.15); };
        place(sheepGeo(0.4), woolMat, sheep.filter((_, i) => i % 3 !== 0), stand);      // grazing, heads down
        place(sheepGeo(0.86), woolMat, sheep.filter((_, i) => i % 3 === 0), stand);     // looking up

        // cut fields with rows of stooks in the vale
        const stooks = []; let fields = 0;
        for (let n = 0; n < 5000 && fields < 26; n++) {
          const i = Math.floor(rnd() * N);
          if (P[i].y > 150) continue;
          const off = (rnd() < 0.5 ? -1 : 1) * (48 + rnd() * 50), x = P[i].x + R[i].x * off, z = P[i].z + R[i].z * off;
          if (!open(x, z) || roadGap(x, z) < 40 || slopeAt(x, z) > 0.1 || placed.some(s => Math.hypot(s.x - x, s.z - z) < 110)) continue;
          placed.push({ x, z }); ctx.stamp(x, z, 46, 0.5); ctx.tintGround(x, z, 46, [1.5, 1.22, 0.6]); fields++;
          const a = Math.atan2(T[i].z, T[i].x), c = Math.cos(a), sn = Math.sin(a);
          for (let u = -3; u <= 3; u++) for (let v = -2; v <= 2; v++) {
            const du = u * 9 + (rnd() - 0.5) * 1.5, dv = v * 10 + (rnd() - 0.5) * 1.5, sx = x + du * c - dv * sn, sz = z + du * sn + dv * c;
            if (!real.wood(sx, sz) && roadGap(sx, sz) > 12) stooks.push([sx, sz]);
          }
        }
        const [stc, stg] = canvas2d(64, 64); stg.fillStyle = '#b8964a'; stg.fillRect(0, 0, 64, 64);
        for (let i = 0; i < 260; i++) { const l = 150 + rnd() * 80 | 0; stg.fillStyle = `rgb(${l},${l * 0.8 | 0},${l * 0.42 | 0})`; stg.fillRect(rnd() * 64, 0, 1 + rnd() * 1.5, 64); }
        const straw = new THREE.CanvasTexture(stc); straw.colorSpace = THREE.SRGBColorSpace;
        place(new THREE.ConeGeometry(0.62, 1.5, 7).translate(0, 0.75, 0), new THREE.MeshStandardMaterial({ map: straw, roughness: 1 }), stooks,
          (x, z) => { ps.set(x, meshH(x, z) - 0.05, z); q.setFromAxisAngle(up, rnd() * 6.283); sc.set(1.3 + rnd() * 0.5, 1.25 + rnd() * 0.45, 1.3 + rnd() * 0.5); col.setScalar(0.85 + rnd() * 0.15); });
        Object.assign(built, { sheep: sheep.length, stooks: stooks.length, fields, flocks });
      }

      /* ---------- English broadleaf woods where the map has woodland, and the mapped street and field trees ---------- */
      {
        const oak = ctx.trees.broadleaf();
        const spots = [], taken = new Set(), cellKey = (x, z) => Math.floor(x / 10) * 4096 + Math.floor(z / 10);
        for (const [bx, bz, w] of real.osm.buildings) for (let dx = -w / 2 - 4; dx <= w / 2 + 4; dx += 10) for (let dz = -w / 2 - 4; dz <= w / 2 + 4; dz += 10) taken.add(cellKey(bx + dx, bz + dz));
        for (const [x, z] of real.osm.trees) { const nr = nearRoad(x, z); if (!nr || nr.d > 5.5) spots.push([x, meshH(x, z), z]); }
        for (let n = 0; n < 320000 && spots.length < 26000; n++) {
          const x = (rnd() - 0.5) * TS * 0.78, z = (rnd() - 0.5) * TS * 0.78, nr = nearRoad(x, z), d = nr ? nr.d : 999;
          if (d < 11) continue;
          if (!real.wood(x, z) || taken.has(cellKey(x, z))) continue;      // trees where the map says there is woodland, and never on a building
          spots.push([x, meshH(x, z), z]);
        }
        ctx.trees.plant(oak, spots);
      }

      /* ---------- buildings, hedges and walls ---------- */
      if (real.osm.buildings.length) {
        const speck = (g, w, h, base, spread, n) => { for (let i = 0; i < n; i++) { const l = base + (rnd() - 0.5) * spread | 0; g.fillStyle = `rgba(${l},${l - 4},${l - 14},0.5)`; g.fillRect(rnd() * w, rnd() * h, 2 + rnd() * 5, 1 + rnd() * 2); } };
        // one bay of wall with one window; repeated across each wall so windows are never cut in half
        const [wc, wg] = canvas2d(128, 128);
        wg.fillStyle = '#d9d2c2'; wg.fillRect(0, 0, 128, 128); speck(wg, 128, 128, 205, 50, 900);
        wg.fillStyle = '#efebe0'; wg.fillRect(40, 30, 48, 64);
        wg.fillStyle = '#27303a'; wg.fillRect(44, 34, 40, 56);
        wg.fillStyle = '#efebe0'; wg.fillRect(63, 34, 2, 56); wg.fillRect(44, 61, 40, 2); wg.fillRect(36, 94, 56, 5);
        const wallMap = new THREE.CanvasTexture(wc); wallMap.wrapS = wallMap.wrapT = THREE.RepeatWrapping; wallMap.colorSpace = THREE.SRGBColorSpace; wallMap.anisotropy = MAX_ANISO;
        const wallMat = new THREE.MeshStandardMaterial({ map: wallMap, roughness: 0.95 });
        wallMat.onBeforeCompile = s => {
          s.vertexShader = s.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
            #ifdef USE_INSTANCING
              float sx = length(instanceMatrix[0].xyz), sy = length(instanceMatrix[1].xyz), sz = length(instanceMatrix[2].xyz);
              vMapUv = uv * vec2(max(1., floor((abs(normal.x) > 0.5 ? sz : sx) / 3.4 + 0.5)), max(1., floor(sy / 2.8 + 0.5)));
            #endif`);
        };
        const hip = new THREE.BufferGeometry();          // a hipped roof: four slopes up to a short ridge
        hip.setAttribute('position', new THREE.Float32BufferAttribute([
          -.5, 0, -.5, -.25, 1, 0, .25, 1, 0,   -.5, 0, -.5, .25, 1, 0, .5, 0, -.5,
          -.5, 0, .5, .5, 0, .5, .25, 1, 0,     -.5, 0, .5, .25, 1, 0, -.25, 1, 0,
          -.5, 0, -.5, -.5, 0, .5, -.25, 1, 0,   .5, 0, .5, .5, 0, -.5, .25, 1, 0], 3));
        hip.computeVertexNormals();
        const B = real.osm.buildings, box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
        const roofMat = new THREE.MeshStandardMaterial({ roughness: 0.8 });
        const walls = new THREE.InstancedMesh(box, wallMat, B.length), pitched = new THREE.InstancedMesh(hip, roofMat, B.length), flat = new THREE.InstancedMesh(box, roofMat, B.length);
        let np = 0, nf = 0, nw = 0;
        const SHOW_TOWN = false;     // 19th-century Leckhampton: a village among fields, so the modern town is left out
        const KEEP_OUT = 150;        // simple house shapes only hold up at a distance, so none are drawn near the road
        const farFromRoad = (x, z) => { for (let k = 0; k < N; k += 8) { const ex = P[k].x - x, ez = P[k].z - z; if (ex * ex + ez * ez < KEEP_OUT * KEEP_OUT) return false; } return true; };
        B.forEach(([x, z, w, d, ang, h, roof]) => {
          if (!SHOW_TOWN || !farFromRoad(x, z)) return;
          const i = nw++;
          const c = Math.cos(ang), sn = Math.sin(ang);
          let lo = 1e9, hi = -1e9;
          for (const [u, v] of [[0, 0], [w / 2, d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [-w / 2, -d / 2]]) { const y = meshH(x + u * c - v * sn, z + u * sn + v * c); lo = Math.min(lo, y); hi = Math.max(hi, y); }
          q.setFromAxisAngle(up, -ang);
          walls.setMatrixAt(i, m4.compose(ps.set(x, lo - 0.4, z), q, sc.set(w, h + hi - lo + 0.4, d)));
          walls.setColorAt(i, col.setHSL(0.1, 0.2, 0.56 + rnd() * 0.08));                // one muted stone, so the town reads as a single mass
          const slate = col.setHSL(0.6, 0.06, 0.2 + rnd() * 0.06);
          if (roof) { pitched.setMatrixAt(np, m4.compose(ps.set(x, hi + h, z), q, sc.set(w + 0.8, Math.min(3.4, d * 0.34), d + 0.8))); pitched.setColorAt(np++, slate); }
          else { flat.setMatrixAt(nf, m4.compose(ps.set(x, hi + h, z), q, sc.set(w + 0.3, 0.3, d + 0.3))); flat.setColorAt(nf++, slate); }
        });
        walls.count = nw; pitched.count = np; flat.count = nf;
        for (const m of [walls, pitched, flat]) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; scene.add(m); }

        // hedges and dry-stone walls, laid in short pieces that follow the ground
        const [hc, hg] = canvas2d(64, 64); hg.fillStyle = '#263a17'; hg.fillRect(0, 0, 64, 64);
        for (let i = 0; i < 500; i++) { const l = 30 + rnd() * 50 | 0; hg.fillStyle = `rgb(${l * 0.7 | 0},${l + 20},${l * 0.4 | 0})`; hg.fillRect(rnd() * 64, rnd() * 64, 2 + rnd() * 3, 2 + rnd() * 3); }
        const [sc2, sg] = canvas2d(64, 64); sg.fillStyle = '#9c927c'; sg.fillRect(0, 0, 64, 64); speck(sg, 64, 64, 150, 90, 500);
        const tex = c => { const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; return t; };
        const L = real.osm.lines, kinds = [
          new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ map: tex(hc), roughness: 1 }), L.length),
          new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ map: tex(sc2), roughness: 1 }), L.length)], n = [0, 0];
        for (const [x1, z1, x2, z2, kind] of L) {
          const mx = (x1 + x2) / 2, mz = (z1 + z2) / 2, len = Math.hypot(x2 - x1, z2 - z1);
          q.setFromAxisAngle(up, -Math.atan2(z2 - z1, x2 - x1));
          kinds[kind].setMatrixAt(n[kind]++, m4.compose(ps.set(mx, meshH(mx, mz) - 0.5, mz), q, kind ? sc.set(len + 0.3, 1.6, 0.55) : sc.set(len + 0.5, 2.1 + rnd() * 0.3, 1.3 + rnd() * 0.3)));
        }
        kinds.forEach((m, k) => { m.count = n[k]; m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; scene.add(m); });
      }

      /* ---------- smoke from the quarry workings on the scarp ---------- */
      if (real.quarry) {
        const [qx, qz] = real.quarry, cands = [], src = [];
        for (let n = 0; n < 400; n++) {
          const x = qx + (rnd() - 0.5) * 520, z = qz + (rnd() - 0.5) * 520;
          cands.push([Math.hypot(demH(x + 10, z) - demH(x - 10, z), demH(x, z + 10) - demH(x, z - 10)), x, z]);
        }
        cands.sort((a, b) => b[0] - a[0]);                     // the steepest ground nearby is the quarry face
        for (const [, x, z] of cands) { if (src.length < 3 && src.every(s => Math.hypot(s[0] - x, s[1] - z) > 70)) src.push([x, z]); }
        const PUFFS = 46, n = src.length * PUFFS, a = new Float32Array(n * 3), ph = new Float32Array(n);
        src.forEach(([x, z], k) => { for (let i = 0; i < PUFFS; i++) { a.set([x, meshH(x, z) + 1.5, z], (k * PUFFS + i) * 3); ph[k * PUFFS + i] = rnd(); } });
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(a, 3)); g.setAttribute('aPh', new THREE.BufferAttribute(ph, 1));
        const smoke = new THREE.Points(g, new THREE.ShaderMaterial({
          transparent: true, depthWrite: false, uniforms: { uTime, uPx, uCol: uCloudHaze },
          vertexShader: `uniform float uTime, uPx; attribute float aPh; varying float vA;
            void main(){
              float age = fract(uTime * 0.035 + aPh);                                   // each puff lives about half a minute
              vec3 p = position + vec3(2.2, 0., 1.1) * age * 38.                        // drifts downwind
                     + vec3(sin(aPh * 40. + age * 5.) * 3. * age, age * 30. + age * age * 26., cos(aPh * 31. + age * 4.) * 3. * age);
              vec4 mv = viewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv;
              gl_PointSize = (5. + age * 26.) * uPx / -mv.z;
              vA = smoothstep(0., 0.08, age) * (1. - age) * 0.5;
            }`,
          fragmentShader: 'uniform vec3 uCol; varying float vA; void main(){ float r = length(gl_PointCoord - 0.5); gl_FragColor = vec4(uCol * 1.05, smoothstep(0.5, 0.15, r) * vA); }'
        }));
        smoke.frustumCulled = false; smoke.renderOrder = 3; scene.add(smoke);
        built.smoke = src.map(([x, z]) => [Math.round(x), Math.round(z)]);
      }
    },
  };
})();
