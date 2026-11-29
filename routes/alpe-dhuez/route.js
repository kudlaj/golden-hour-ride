// The Garmin track supplies the road. The valley, rocky slopes and woods are procedural.
window.RIDE_ROUTES['alpe-dhuez'] = {
  name: 'Alpe d’Huez',
  short: 'Alpe d’Huez',
  loading: 'Building the Alpe d’Huez climb…',
  credit: 'Road and elevations from the supplied Garmin course · Illustrated Alpine terrain',
  closed: false,
  laneOffset: 1.75,
  look: {
    sun: { elev: 24, az: -54 },
    sky: { turbidity: 3.6, rayleigh: 1.6 },
    snowLine: [1450, 1740],
    grassPalette: ['#465636', '#808057', '#abb378', '#7a8a52'],
    presets: { golden: { fog: 0.00025 } },
  },

  async load(ctx) {
    await ctx.addScript(ctx.dir + 'data.js');
  },

  road() {
    // Put the valley floor near scene zero, below the engine's cloud layer.
    return window.RIDE_COURSES.alpeDhuez.map(([x, elevation, z]) => [x, elevation - 710, z]);
  },

  terrain({ smooth, fbm, ridged }) {
    // Fit a hillside through the road elevations. Interpolate local deviations from
    // its prevailing slope on a coarse grid, then add the ridges across the valley.
    const size = 7600, step = 100, width = size / step + 1;
    const corrections = new Float32Array(width * width);
    const anchors = this.road().filter((_, i) => i % 4 === 0);
    const flank = (x, z) => 530 + 0.40 * x - 0.09 * z;
    for (let j = 0; j < width; j++) for (let i = 0; i < width; i++) {
      const x = i * step - size / 2, z = j * step - size / 2;
      let sum = 0, weights = 0;
      for (const [ax, ay, az] of anchors) {
        const d2 = (ax - x) ** 2 + (az - z) ** 2 + 400;
        const w = 1 / (d2 * d2);
        sum += w * (ay - flank(ax, az)); weights += w;
      }
      corrections[j * width + i] = sum / weights;
    }
    return {
      size, cells: 760, blend: [13, 55],
      height(x, z) {
        const gx = (x + size / 2) / step, gz = (z + size / 2) / step;
        const i = Math.min(width - 2, Math.floor(gx)), j = Math.min(width - 2, Math.floor(gz));
        const k = j * width + i, u = gx - i, v = gz - j;
        const offset = (1 - v) * ((1 - u) * corrections[k] + u * corrections[k + 1])
          + v * ((1 - u) * corrections[k + width] + u * corrections[k + width + 1]);
        const ravine = x + 1880 - z * 0.12 + 110 * Math.sin(z / 560);
        const rock = ridged(x / 370, z / 460);
        const opposite = smooth(0, 1660, -ravine) * (1040 + 540 * rock);
        const crags = smooth(35, 460, Math.abs(ravine)) * (fbm(x / 150, z / 195) - 0.5) * 85;
        return Math.max(2, flank(x, z) + offset) + opposite + crags;
      },
    };
  },

  scenery({ THREE, trees, scene, rnd, meshH, nearRoad, fbm, P, R, T, N, TS }) {
    const pines = [], hardwoods = [];
    for (let i = 0; i < 58000; i++) {
      const x = (rnd() - 0.5) * TS, z = (rnd() - 0.5) * TS;
      const y = meshH(x, z);
      if (y > 990 + fbm(x / 230, z / 230) * 120 || fbm(x / 170, z / 170) < 0.48) continue;
      const road = nearRoad(x, z);
      if (road && road.d < 13) continue;
      (y < 660 && rnd() < 0.55 ? hardwoods : pines).push([x, y, z]);
    }
    trees.plant(trees.pine(), pines);
    trees.plant(trees.broadleaf(), hardwoods);

    // Low masonry parapets follow the outside edge of the sharper bends.
    const segments = [], up = new THREE.Vector3(0, 1, 0);
    for (let i = 8; i < N - 10; i += 2) {
      const before = T[i - 8], after = T[i + 8];
      if (before.dot(after) > 0.93) continue;
      const side = before.x * after.z - before.z * after.x > 0 ? -1 : 1;
      const edge = j => P[j].clone().addScaledVector(R[j], side * 4.6);
      segments.push([edge(i), edge(i + 2)]);
    }
    const walls = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0xaaa69c, roughness: 0.97 }), segments.length);
    const axis = new THREE.Vector3(1, 0, 0), obj = new THREE.Object3D();
    segments.forEach(([a, b], i) => {
      const line = b.clone().sub(a);
      obj.position.copy(a).lerp(b, 0.5).addScaledVector(up, 0.18);
      obj.scale.set(line.length() + 0.06, 0.92, 0.38);
      obj.quaternion.setFromUnitVectors(axis, line.normalize());
      obj.updateMatrix(); walls.setMatrixAt(i, obj.matrix);
    });
    walls.castShadow = walls.receiveShadow = true;
    scene.add(walls);
  },
};
