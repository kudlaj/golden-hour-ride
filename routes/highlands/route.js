// A fictional Highland glen. The road follows the south bank eastwards,
// climbs onto the northern shoulder, then drops back to the head of the loch.
window.RIDE_ROUTES.highlands = {
  name: 'the Highland loch loop',
  short: 'Highlands',
  loading: 'Building the Highland glen…',
  look: {
    sun: { elev: 16, az: -58 },
    hemi: [0xc1cfe0, 0x756244],
    weather: 'overcast',
    grassPalette: ['#393323', '#867851', '#b4a378', '#968a66'],
    presets: { overcast: { fog: 0.00046, dome: 0.86, hemi: 5.3, sun: 2.7 }, mist: { fog: 0.0026 } },
    snowLine: [610, 740],
  },

  road() {
    return [
      [-750, 43, 96], [-550, 35, 158], [-320, 34, 183], [-115, 38, 228],
      [120, 37, 206], [365, 33, 174], [565, 39, 155], [755, 48, 82],
      [895, 58, 94], [1020, 68, -4], [956, 78, -130], [794, 92, -206],
      [696, 105, -365], [505, 118, -415], [335, 131, -525], [118, 140, -510],
      [-86, 130, -433], [-292, 115, -465], [-452, 102, -374], [-625, 94, -341],
      [-755, 81, -234], [-918, 68, -211], [-1022, 60, -91], [-942, 53, 2],
    ];
  },

  terrain({ smooth, fbm, ridged }) {
    return {
      size: 4000, cells: 500, blend: [11, 60],
      height(x, z) {
        const noise = fbm(x / 135 + 7, z / 135 + 2, 3);
        const shore = Math.hypot(x / 690, (z - 24 * Math.sin(x / 180)) / 152)
          + 0.16 * (noise - 0.5);
        const moor = 37 + 95 * smooth(-35, 530, -z) + 18 * (noise - 0.5);
        const floor = 12 + (moor - 12) * smooth(0.74, 1.38, shore);
        // Two broken ridgelines frame the glen. Lower saddles leave long views down the water.
        const north = z < 0;
        const spine = north ? 1070 + 175 * Math.sin(x / 390) : 1160 + 210 * Math.cos(x / 470 + 1);
        const spur = (fbm(x / 340, z / 510, 3) - 0.45) * 300;
        const cross = Math.abs(z) - spine - spur;
        const flank = Math.exp(-Math.pow(cross / (north ? 440 : 510), 2));
        const summit = north ? 320 + 115 * Math.cos(x / 280) : 285 + 145 * Math.sin(x / 390);
        const crag = ridged(x / 270 + z / 610, z / 530 + 4);
        const scree = (noise - 0.45) * 45 + 55 * crag;
        return floor + smooth(520, 870, Math.abs(z)) * flank * (summit + scree)
          + smooth(1060, 1800, Math.abs(x)) * (110 + 145 * crag);
      },
    };
  },

  scenery({ THREE, scene, rnd, meshH, nearRoad, trees, tPos, tCol, fbm, smooth, built, uTime, imgTex, textures }) {
    const waterLevel = 26;
    // The basin cuts the shoreline into a single level water surface.
    const surface = new THREE.PlaneGeometry(1780, 490, 144, 40);
    const vertices = surface.attributes.position;
    const waterColors = [];
    const deep = new THREE.Color(0x374e53), peat = new THREE.Color(0x645c42);
    const color = new THREE.Color();
    for (let i = 0; i < vertices.count; i++) {
      const depth = waterLevel - meshH(vertices.getX(i), -vertices.getY(i));
      color.copy(peat).lerp(deep, smooth(0, 5, depth));
      waterColors.push(color.r, color.g, color.b);
    }
    surface.setAttribute('color', new THREE.Float32BufferAttribute(waterColors, 3));
    const water = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.23, metalness: 0.16 });
    // Bake the skyline seen from mid-loch once. Sampling it in the reflection
    // avoids rendering the entire ride a second time for the water.
    const bearings = 256, skyline = new Uint8Array(bearings * 4);
    for (let i = 0; i < bearings; i++) {
      const bearing = (i + 0.5) / bearings * Math.PI * 2 - Math.PI;
      let slope = 0;
      for (let d = 80; d < 1940; d += 24) {
        slope = Math.max(slope, (meshH(d * Math.cos(bearing), d * Math.sin(bearing)) - waterLevel) / d);
      }
      skyline[i * 4] = Math.round(Math.min(1, slope) * 255);
      skyline[i * 4 + 3] = 255;
    }
    const horizon = new THREE.DataTexture(skyline, bearings, 1);
    horizon.wrapS = THREE.RepeatWrapping;
    horizon.minFilter = horizon.magFilter = THREE.LinearFilter;
    horizon.needsUpdate = true;
    water.onBeforeCompile = shader => {
      shader.uniforms.uTime = uTime;
      shader.uniforms.uHorizon = { value: horizon };
      shader.vertexShader = 'varying vec2 vLoch;\n' + shader.vertexShader.replace(
        '#include <begin_vertex>', '#include <begin_vertex>\n vLoch = position.xy;');
      shader.fragmentShader = 'uniform float uTime; uniform sampler2D uHorizon; varying vec2 vLoch;\n' + shader.fragmentShader.replace(
        '#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        // Fade short ripples as they become smaller than a screen pixel.
        vec2 phase = vec2(dot(vLoch, vec2(0.8, 2.4)), dot(vLoch, vec2(-1.5, 4.5)));
        phase += vec2(sin(vLoch.x * 0.18), sin(vLoch.y * 0.27)) + uTime * vec2(1.5, 2.1);
        vec2 wave = cos(phase) * (1.0 - smoothstep(vec2(0.4), vec2(3.0), fwidth(phase)));
        normal = normalize(normal + mat3(viewMatrix) * vec3(0.026 * wave.x - 0.02 * wave.y, 0.0,
          -0.075 * wave.x - 0.055 * wave.y));`).replace('#include <opaque_fragment>', `
        vec3 refl = inverseTransformDirection(reflect(-normalize(vViewPosition), normal), viewMatrix);
        float angle = atan(refl.z, refl.x) / 6.2831853 + 0.5;
        float ridge = texture2D(uHorizon, vec2(angle, 0.5)).r;
        float elevation = refl.y / max(0.01, length(refl.xz));
        float land = 1.0 - smoothstep(ridge - 0.04, ridge + 0.04, elevation);
        outgoingLight *= mix(vec3(1.0), vec3(0.42, 0.49, 0.46), land);
        #include <opaque_fragment>`);
    };
    const loch = new THREE.Mesh(surface, water);
    loch.rotation.x = -Math.PI / 2;
    loch.position.y = waterLevel;
    scene.add(loch);

    // Broad sweeps of russet bracken and muted purple heather across the slopes.
    for (let i = 0; i < tPos.length; i += 3) {
      const bloom = smooth(0.27, 0.67, fbm(tPos[i] / 76, tPos[i + 2] / 76, 3));
      const upland = smooth(95, 310, tPos[i + 1]);
      tCol[i] *= 1.04 + bloom * 0.18 - upland * 0.12;
      tCol[i + 1] *= 0.92 - bloom * 0.16;
      tCol[i + 2] *= 0.78 + bloom * 0.23 + upland * 0.10;
    }

    const pines = [], birches = [];
    for (let i = 0; i < 1050; i++) {
      const x = -865 + (rnd() - 0.5) * 620, z = -70 + (rnd() - 0.5) * 530;
      const y = meshH(x, z), road = nearRoad(x, z);
      if (y > waterLevel + 2 && y < 84 && (!road || road.d > 14)
          && fbm(x / 83, z / 83, 3) > 0.53) {
        if (z > 25 && x > -900) continue; // open up the exposed south bank
        (y < 52 && rnd() < 0.44 ? birches : pines).push([x, y, z]);
      }
    }
    trees.plant(trees.pine(), pines);
    trees.plant(trees.broadleaf(), birches);

    // Glacial erratics, including partly submerged stones at the water's edge.
    const granite = new THREE.IcosahedronGeometry(1, 2);
    const face = granite.attributes.position;
    for (let i = 0; i < face.count; i++) {
      const x = face.getX(i), y = face.getY(i), z = face.getZ(i);
      const scale = 0.82 + 0.36 * fbm(x * 2 + z, y * 2 + 3, 3);
      face.setXYZ(i, x * scale, Math.min(y * scale, 0.72 + x * 0.09), z * scale);
    }
    granite.computeVertexNormals();
    const rocks = new THREE.InstancedMesh(granite,
      new THREE.MeshStandardMaterial({ map: imgTex(textures.rock, true), roughness: 0.96 }), 520);
    const stone = new THREE.Object3D();
    let count = 0;
    for (let i = 0; i < rocks.instanceMatrix.count; i++) {
      const x = (rnd() - 0.5) * 2400, z = (rnd() - 0.5) * 1360;
      const y = meshH(x, z), road = nearRoad(x, z);
      if (y < waterLevel - 1 || (road && road.d < 12)) continue;
      const size = 0.32 + 2.4 * Math.pow(rnd(), 2);
      stone.position.set(x, y - size * 0.18, z);
      stone.scale.set(size * 1.55, size * 0.84, size);
      stone.rotation.set(rnd() * 0.4, rnd() * Math.PI, rnd() * 0.4);
      stone.updateMatrix();
      rocks.setMatrixAt(count++, stone.matrix);
    }
    rocks.count = count;
    rocks.castShadow = rocks.receiveShadow = true;
    scene.add(rocks);
    built.boulders = count;
  },
};
