/* A starting point for a new route: rolling farmland round an oval loop, with clumps of broadleaf trees and a white
   post at every kilometre.

   To make your own: copy this folder to routes/<name>/ (a name without a leading _), change the line below to
   window.RIDE_ROUTES['<name>'], and change what you like. Ride it with ?route=<name>; the Course button finds it on
   its own. This one is in a folder starting with _ so the Course button leaves it out; try it with ?route=_template.

   Every function is handed ctx (see README.md): three.js as ctx.THREE, the scene, ctx.rnd() for random numbers (use it
   rather than Math.random, so the world comes out the same every time), ctx.fbm(x, z) for smooth noise, and, once they
   exist, the road (ctx.P, ctx.R, ctx.N, ctx.LEN, ctx.nearRoad) and the ground (ctx.meshH).
   A plain script, not a module, so that the page still works when opened straight from disk. */
window.RIDE_ROUTES._template = {
  name: 'the farmland loop',
  short: 'Farmland',                  // on the Course button and in the ride log
  loading: 'Building the farmland…',
  start: 0,                           // metres along the road where the ride begins
  credit: '',                         // shown in the corner: say where any real data came from

  // How it looks. Anything left out keeps the valley's setting (LOOK_DEFAULTS in index.html).
  look: {
    sun: { elev: 18, az: 40 },        // a higher afternoon sun, from another side
    sky: { turbidity: 4, rayleigh: 1.6 },   // clearer, paler sky
    hemi: [0xb4c6f0, 0x5d6a3a],       // light from the sky, and bounced off green fields
    presets: { golden: { sun: 8, expo: 0.36 } },   // a softer golden light
  },

  // Optional: other looks with ?theme=<name>, laid over the look above; scenery() can check ctx.theme.
  themes: {
    winter: { snow: true, grass: false, weathers: ['snow', 'golden', 'overcast', 'mist'], weather: 'snow' },
  },

  // Optional: fetch the route's own files first, e.g. await ctx.addScript(ctx.dir + 'data.js').
  // async load(ctx) {},

  // The road: a closed loop of [x, y, z] points in metres (x east, y up, z south). Points a few tens of metres apart are
  // plenty; the ride smooths them into a curve. Keep the loop from crossing itself.
  road() {
    const pts = [];
    for (let i = 0; i < 32; i++) {
      const a = i / 32 * Math.PI * 2;
      pts.push([Math.cos(a) * 620, 30 + 22 * Math.sin(a) + 6 * Math.sin(a * 3), Math.sin(a) * 380]);   // one long drag up, one long run down
    }
    return pts;
  },

  // The ground: a square `size` metres across in `cells` steps (about 8 m each is right), and its height at any point.
  // Near the road it is eased down to meet it, between blend[0] and blend[1] metres out.
  terrain({ fbm, smooth }) {
    return {
      size: 2400, cells: 300,
      blend: [8, 50],
      height(x, z) {
        const r = Math.hypot(x / 620, z / 380);                                   // 1 on the road's oval
        let h = 30 + (fbm(x / 260 + 3, z / 260 + 8) - 0.5) * 60;                 // rolling fields
        h += smooth(1.3, 2.2, r) * fbm(x / 500, z / 500, 4) * 160;               // higher downs beyond the loop
        return h;
      },
      // shadowBake(x, z) is optional: 0 where the sun's live shadows reach, 1 where ridge shadows should be baked in.
    };
  },

  // Everything else on the route.
  scenery(ctx) {
    const { THREE, scene, rnd, fbm, meshH, nearRoad, P, R, N, LEN, TS } = ctx;

    // Clumps of broadleaf trees: pick spots, then plant them. ctx.trees.pine({ snow }) gives pines instead.
    const oak = ctx.trees.broadleaf(), spots = [];
    for (let n = 0; n < 60000 && spots.length < 5000; n++) {
      const x = (rnd() - 0.5) * TS * 0.8, z = (rnd() - 0.5) * TS * 0.8, nr = nearRoad(x, z);
      if (nr && nr.d < 12) continue;                                              // keep the road clear
      if (fbm(x / 120 + 9, z / 120 + 2, 3) < 0.56) continue;                     // only where the noise is high: clumps
      spots.push([x, meshH(x, z), z]);
    }
    ctx.trees.plant(oak, spots);

    // Your own meshes: a white post on the right of the road at every kilometre.
    const km = Math.floor(LEN / 1000);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.15, 1.1, 0.15).translate(0, 0.55, 0),
      new THREE.MeshStandardMaterial({ color: 0xeeeeea, roughness: 0.7 }), Math.max(km, 1));
    const m4 = new THREE.Matrix4();
    for (let k = 0; k < km; k++) {
      const i = Math.round(k * 1000 / LEN * N) % N, x = P[i].x + R[i].x * 5, z = P[i].z + R[i].z * 5;
      posts.setMatrixAt(k, m4.makeTranslation(x, meshH(x, z), z));
    }
    posts.count = km; posts.castShadow = true; posts.receiveShadow = true;
    scene.add(posts);

    // Other things to try: ctx.stamp(x, z, 40, 0.5) cuts the grass short in a circle (a mown field);
    // ctx.tintGround(x, z, 40, [1.4, 1.2, 0.6]) colours the ground there (straw); pushing x, y, z onto ctx.lights.p
    // and r, g, b onto ctx.lights.c adds a glowing point; ctx.built.<name> = count shows up in window.ride.built.
    ctx.built.posts = km;
  },
};
