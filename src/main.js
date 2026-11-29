import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

import { rnd, hash, vnoise, fbm, ridged } from './util/noise.js';
import { smooth, mmss, esc } from './util/math.js';
import { keep } from './util/store.js';
import { $, canvas2d, addScript, loadImg, listFolders } from './util/dom.js';
import { RIDER_KG, BIKE_KG, nextSpeed } from './sim/physics.js';
import { FTMS, FTMS_POINT, FTMS_BIKE, BKOOL, BKOOL_CMD, BKOOL_DATA, OP_CONTROL, bkoolGrade, bkoolWeights, BKOOL_NO_WIND, bkoolData,
  ftmsTargetPower, simParams, ftmsReply, ftmsPower, ftmsCadence, cpsPower, cpsCadence, hrBpm } from './devices/protocol.js';
import { ZONES, zoneOf, fromMyWhoosh, total, fracAt, stepName, stepWatts as stepWattsAt, onTarget } from './training/workout.js';

const V3 = THREE.Vector3;

/* ---------- the route: one folder in routes/ each, holding a route.js (see README.md) ---------- */
// What a route can set about how it looks, and what it gets if it says nothing. A route sets these in `look`, and a
// theme (?theme=…, if the route has one) sets them again on top.
const LOOK_DEFAULTS = {
  sun: { elev: 11, az: -24 },                 // degrees above the horizon, and round from the north
  sky: { turbidity: 7, rayleigh: 2.2 },       // three.js Sky: haze, and how blue
  hemi: [0xa9b8ee, 0x6b563a],                 // light from the sky above and the ground below
  snow: false,                                // snow over the ground, ploughed to the road's edges
  grass: true,                                // grass tufts along the verge and the meadow that travels with you
  snowLine: [330, 430],                       // above this height (m), snow on the gentler slopes
  weathers: ['golden', 'overcast', 'rain', 'mist'],     // the weather buttons offered (Starry is added on a local copy)
  weather: 'golden',                          // the weather to begin in
  presets: {},                                // changes to the weathers themselves: { golden: { sun: 8, expo: 0.3 }, … }
  scenePlan: [['golden', 200], ['mist', 110], ['rain', 130], ['overcast', 70], ['golden', 90]],   // ?scenery: weather in turn, seconds each
};
const Q = new URLSearchParams(location.search);
const DEFAULT_ROUTE = 'valley';
const ROUTE_ID = (Q.get('route') || Q.get('course') || DEFAULT_ROUTE).replace(/[^\w-]/g, '') || DEFAULT_ROUTE;   // ?course= is the older name
const ROUTE_V = 3;          // bump when a route.js changes, so browsers don't reuse an old copy
window.RIDE_ROUTES = window.RIDE_ROUTES || {};
try {
  await addScript(`routes/${ROUTE_ID}/route.js?v=${ROUTE_V}`);
  if (!window.RIDE_ROUTES[ROUTE_ID]) throw new Error(`routes/${ROUTE_ID}/route.js did not add window.RIDE_ROUTES['${ROUTE_ID}']`);
} catch (err) { rideFailed(`The route “${ROUTE_ID}” did not load. Check the address and the connection, and reload the page.`); throw err; }
const route = window.RIDE_ROUTES[ROUTE_ID];
const THEME = route.themes && route.themes[Q.get('theme')] ? Q.get('theme') : null;
const LOOK = { ...LOOK_DEFAULTS, ...route.look, ...(THEME ? route.themes[THEME] : null) };
$('loading').textContent = route.loading || `Building ${route.name || ROUTE_ID}…`;

/* ---------- photo-scanned surfaces (Poly Haven, CC0) ---------- */
const TEX = ['asphalt_02_diff_2k', 'asphalt_02_nor_gl_2k', 'leafy_grass_diff_2k', 'leafy_grass_nor_gl_1k', 'rock_face_03_diff_1k', 'gravel_ground_01_diff_1k'];
let imgs;
try { imgs = await Promise.all(TEX.map(n => loadImg(`assets/${n}.jpg`))); }
catch (err) { rideFailed('The road and grass textures did not load. Check the connection and reload the page.'); throw err; }
const [imgAsphalt, imgAsphaltN, imgGrass, imgGrassN, imgRock, imgGravel] = imgs;
const imgTex = (img, srgb) => {
  const t = new THREE.Texture(img); t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = MAX_ANISO; t.needsUpdate = true; return t;
};

/* ---------- renderer ---------- */
const renderer = new THREE.WebGLRenderer({ canvas: $('c'), antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.33;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();
$('c').addEventListener('webglcontextlost', e => {
  e.preventDefault(); console.warn('ride: graphics context lost');
  const b = document.createElement('div'); b.id = 'lost'; b.textContent = 'Graphics were reset by the browser. Reloading…';
  b.style.cssText = 'position:fixed;inset:0;display:grid;place-items:center;background:rgba(10,9,8,.8);letter-spacing:.1em;font-size:13px';
  document.body.append(b);
  setTimeout(() => location.reload(), 1500);
});

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(64, innerWidth / innerHeight, 0.05, 9000);
scene.add(camera);
const uPx = { value: innerHeight * Math.min(devicePixelRatio, 2) / (2 * Math.tan(0.6)) };      // metres to pixels at 1 m; kept up to date on resize

/* ---------- sky, sun, haze ---------- */
const SUN_ELEV = LOOK.sun.elev, SUN_AZ = LOOK.sun.az;
const sunDir = new V3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - SUN_ELEV), THREE.MathUtils.degToRad(SUN_AZ));
const sunFlat = new V3(sunDir.x, 0, sunDir.z).normalize();

const sky = new Sky();
sky.scale.setScalar(450000);
Object.assign(sky.material.uniforms.turbidity, { value: LOOK.sky.turbidity });
Object.assign(sky.material.uniforms.rayleigh, { value: LOOK.sky.rayleigh });
Object.assign(sky.material.uniforms.mieCoefficient, { value: 0.004 });
Object.assign(sky.material.uniforms.mieDirectionalG, { value: 0.82 });
sky.material.uniforms.sunPosition.value.copy(sunDir);

const envScene = new THREE.Scene();
envScene.add(sky);
const pmrem = new THREE.PMREMGenerator(renderer);
let envRT = pmrem.fromScene(envScene);
scene.environment = envRT.texture;

// Read the sky's own horizon colour so the haze melts into it.
function sampleSky(dir) {
  const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.FloatType });
  const cam = new THREE.PerspectiveCamera(2, 1, 0.1, 10);
  cam.lookAt(dir);
  renderer.setRenderTarget(rt);
  renderer.render(envScene, cam);
  const px = new Float32Array(64);
  renderer.readRenderTargetPixels(rt, 0, 0, 4, 4, px);
  renderer.setRenderTarget(null);
  rt.dispose();
  const ok = isFinite(px[0]) && px[0] + px[1] + px[2] > 0.01;
  return ok ? new THREE.Color(px[0], px[1], px[2]) : new THREE.Color(0.9, 0.62, 0.42);
}
const hazeDir = new V3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(88), THREE.MathUtils.degToRad(SUN_AZ + 55));
const hazeCol = sampleSky(hazeDir);
scene.add(sky);
scene.fog = new THREE.FogExp2(hazeCol, 0.0007);

const sun = new THREE.DirectionalLight(0xffb070, 10);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 1, far: 700 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.6;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(LOOK.hemi[0], LOOK.hemi[1], 2.2);
scene.add(hemi);

/* ---------- the route's own data, then its road ---------- */
// Scenery mode (?scenery): the ride drifts along on its own at a gentle pace with nothing on screen and the weather
// slowly changing, for leaving on in the background. ?scenery=nobars also hides the handlebars.
const SCENERY = Q.get('scenery');
const st0 = {};        // build counts, for checking
const uTime = { value: 0 }, uCloud = { value: 1 }, uMote = { value: 1 }, uMeadow = { value: new THREE.Vector2() }, uSunAmt = { value: 1 };
const uLid = { value: 0 }, uCloudLit = { value: new V3() }, uCloudDark = { value: new V3() }, uCloudHaze = { value: new V3() };
// Everything a route's functions are handed. More is added to it as the world is built: the road (P, T, R, N, LEN,
// nearRoad), then the ground (meshH, TS, TC, TG, TW, tPos, tCol), then the scenery kit (trees, stamp, tintGround, lights).
const ctx = {
  THREE, V3, mergeGeometries, scene, renderer, id: ROUTE_ID, dir: `routes/${ROUTE_ID}/`, theme: THEME, look: LOOK,
  rnd, hash, vnoise, fbm, ridged, smooth, canvas2d, addScript, loadImg, imgTex, MAX_ANISO,
  sunDir, sunFlat, uTime, uPx, uCloudHaze, built: st0,
  textures: { asphalt: imgAsphalt, asphaltNormal: imgAsphaltN, grass: imgGrass, grassNormal: imgGrassN, rock: imgRock, gravel: imgGravel },
};
try { if (route.load) await route.load(ctx); }
catch (err) { rideFailed(`${route.name || ROUTE_ID} did not load. Check the connection and reload the page.`); throw err; }
$('credit').textContent = route.credit || '';
$('course').textContent = 'Course: ' + (route.short || route.name || ROUTE_ID);
{
  // the Course button rides the next route in routes/; if the list can't be read, it goes back to the first
  const go = id => { location.search = id === DEFAULT_ROUTE ? '' : '?route=' + encodeURIComponent(id); };
  const names = listFolders('routes/').catch(() => [DEFAULT_ROUTE]);
  $('course').addEventListener('click', async () => {
    const all = await names, next = all[(all.indexOf(ROUTE_ID) + 1) % all.length];
    if (next && next !== ROUTE_ID) go(next);
  });
}

/* ---------- the road line ---------- */
const ctrl = route.road(ctx).map(p => new V3(p[0], p[1], p[2]));
const closed = route.closed !== false;
const curve = new THREE.CatmullRomCurve3(ctrl, closed, 'centripetal');
curve.arcLengthDivisions = Math.max(4000, ctrl.length * 12);
const LEN = curve.getLength();
const N = Math.floor(LEN / 1.5);
const P = curve.getSpacedPoints(N);
if (closed) P.pop();
const roadIndex = i => closed ? (i + N) % N : Math.max(0, Math.min(N, i));
const T = P.map((_, i) => new V3().subVectors(P[roadIndex(i + 1)], P[roadIndex(i - 1)]).normalize());
const R = T.map(t => new V3(-t.z, 0, t.x).normalize());

function at(s, out) {
  const distance = closed ? ((s % LEN) + LEN) % LEN : Math.max(0, Math.min(LEN, s));
  const f = distance / LEN * N;
  const i = roadIndex(Math.floor(f)), j = roadIndex(i + 1), k = f - Math.floor(f);
  out.p.lerpVectors(P[i], P[j], k);
  out.t.lerpVectors(T[i], T[j], k).normalize();
  if (!closed && s > LEN) out.p.addScaledVector(out.t, s - LEN); // camera lookahead beyond the finish
  out.r.set(-out.t.z, 0, out.t.x).normalize();
  return out;
}
const mkPose = () => ({ p: new V3(), t: new V3(), r: new V3() });

// Spatial hash so "how far is this point from the road" is cheap.
const CELL = 64, grid = new Map(), gkey = (cx, cz) => cx * 4096 + cz;
P.forEach((p, i) => {
  const k = gkey(Math.floor(p.x / CELL), Math.floor(p.z / CELL));
  (grid.get(k) || grid.set(k, []).get(k)).push(i);
});
const near = { d: 0, y: 0, i: 0, side: 0 };
function nearRoad(x, z) {
  const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
  let best = 1e12, bi = -1;
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const arr = grid.get(gkey(cx + dx, cz + dz));
    if (!arr) continue;
    for (const i of arr) { const ex = x - P[i].x, ez = z - P[i].z, d2 = ex * ex + ez * ez; if (d2 < best) { best = d2; bi = i; } }
  }
  if (bi < 0) return null;
  const ex = x - P[bi].x, ez = z - P[bi].z;
  near.d = Math.sqrt(best); near.i = bi;
  near.y = P[bi].y + T[bi].y * (ex * T[bi].x + ez * T[bi].z);
  near.side = ex * R[bi].x + ez * R[bi].z;
  return near;
}

Object.assign(ctx, { P, T, R, N, LEN, at, nearRoad });

/* ---------- terrain: the route's ground, eased down to meet the road ---------- */
const land = route.terrain(ctx);
const BLEND = land.blend || [9, 62];
const shadowBake = land.shadowBake || ((x, z) => { const nr = nearRoad(x, z); return smooth(120, 220, nr ? nr.d : 999); });
function terrainH(x, z) {
  const b = land.height(x, z), n = nearRoad(x, z);
  if (!n) return b;
  const k = smooth(BLEND[0], BLEND[1], n.d);
  return (n.y - 0.6) * (1 - k) + b * k;
}
const TS = land.size, TG = land.cells, TC = TS / TG, TW = TG + 1;
const H = new Float32Array(TW * TW);
const tPos = new Float32Array(TW * TW * 3), tUv = new Float32Array(TW * TW * 2), tCol = new Float32Array(TW * TW * 3);
for (let iz = 0; iz < TW; iz++) for (let ix = 0; ix < TW; ix++) {
  const x = -TS / 2 + ix * TC, z = -TS / 2 + iz * TC, k = iz * TW + ix, h = terrainH(x, z);
  H[k] = h; tPos.set([x, h, z], k * 3); tUv.set([x / 4, z / 4], k * 2);
}
// A switchback can put two different road heights in one terrain cell. Constrain
// the actual triangles under each strip, and index nearby strips for verge planting.
const roadHalfWidth = 3.5, tuftMargin = 0.8;
const vergeSegments = new Map(), pavedVertices = new Uint8Array(H.length);
const groundCell = v => Math.max(0, Math.min(TG - 1, Math.floor((v + TS / 2) / TC)));
for (let i = 0; i < N; i++) {
  const j = roadIndex(i + 1), a = P[i], b = P[j];
  const dx = b.x - a.x, dz = b.z - a.z, horizontal2 = dx * dx + dz * dz;
  const rise = horizontal2 ? (b.y - a.y) / horizontal2 : 0;
  const sx = rise * dx, sz = rise * dz;
  // Lower this plane below both edges at both ends, including on camber-free bends.
  const edgeRise = roadHalfWidth * Math.max(Math.abs(sx * R[i].x + sz * R[i].z), Math.abs(sx * R[j].x + sz * R[j].z));
  const pad = roadHalfWidth + tuftMargin;
  for (let iz = groundCell(Math.min(a.z, b.z) - pad); iz <= groundCell(Math.max(a.z, b.z) + pad); iz++) {
    for (let ix = groundCell(Math.min(a.x, b.x) - pad); ix <= groundCell(Math.max(a.x, b.x) + pad); ix++) {
      const cell = iz * TW + ix;
      if (!vergeSegments.has(cell)) vergeSegments.set(cell, []);
      vergeSegments.get(cell).push(i);
      for (const k of [cell, cell + 1, cell + TW, cell + TW + 1]) {
        pavedVertices[k] = 1;
        const cap = a.y + sx * (tPos[3 * k] - a.x) + sz * (tPos[3 * k + 2] - a.z) - edgeRise - 0.12;
        H[k] = Math.min(H[k], cap);
        tPos[3 * k + 1] = H[k];
      }
    }
  }
}

function tuftTouchesRoad(x, z) {
  const segments = vergeSegments.get(groundCell(z) * TW + groundCell(x));
  if (!segments) return false;
  for (const i of segments) {
    const a = P[i], b = P[roadIndex(i + 1)], dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    if ((x - a.x - t * dx) ** 2 + (z - a.z - t * dz) ** 2 <= (roadHalfWidth + tuftMargin) ** 2) return true;
  }
  return false;
}
const tIdx = new Uint32Array(TG * TG * 6);
for (let iz = 0, q = 0; iz < TG; iz++) for (let ix = 0; ix < TG; ix++) {
  const a = iz * TW + ix, b = a + TW, c = b + 1, d = a + 1;
  tIdx[q++] = a; tIdx[q++] = b; tIdx[q++] = d; tIdx[q++] = b; tIdx[q++] = c; tIdx[q++] = d;
}
// Exact height of the rendered mesh (so grass and trees sit on it, not near it).
function meshH(x, z) {
  const fx = (x + TS / 2) / TC, fz = (z + TS / 2) / TC;
  const ix = Math.min(TG - 1, Math.max(0, Math.floor(fx))), iz = Math.min(TG - 1, Math.max(0, Math.floor(fz)));
  const u = fx - ix, v = fz - iz, a = H[iz * TW + ix], b = H[(iz + 1) * TW + ix], c = H[(iz + 1) * TW + ix + 1], d = H[iz * TW + ix + 1];
  return u + v <= 1 ? a + (d - a) * u + (b - a) * v : c + (b - c) * (1 - u) + (d - c) * (1 - v);
}
const tGeo = new THREE.BufferGeometry();
tGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3));
tGeo.setAttribute('uv', new THREE.BufferAttribute(tUv, 2));
tGeo.setIndex(new THREE.BufferAttribute(tIdx, 1));
tGeo.computeVertexNormals();
{
  const nrm = tGeo.attributes.normal.array, col = new THREE.Color();
  const gA = new THREE.Color(0.8, 0.95, 0.7), gB = new THREE.Color(1.3, 1.15, 0.75), white = new THREE.Color(1, 1, 1), tMix = new Float32Array(TW * TW * 2);
  for (let k = 0; k < TW * TW; k++) {
    const x = tPos[k * 3], h = tPos[k * 3 + 1], z = tPos[k * 3 + 2], ny = nrm[k * 3 + 1];
    const rk = smooth(0.86, 0.66, ny), sn = LOOK.snow ? smooth(0.42, 0.72, ny) * 1.25 : smooth(LOOK.snowLine[0], LOOK.snowLine[1], h) * smooth(0.5, 0.75, ny);
    col.copy(gA).lerp(gB, smooth(0.3, 0.7, fbm(x / 45, z / 45, 3))).lerp(white, rk);   // tint the grass, leave rock alone
    if (LOOK.snow) { const d = 0.9 + 0.2 * fbm(x / 30, z / 30, 3); col.setRGB(d, d, d * 1.04); }          // drifts: faint light and shade across the snow
    tCol.set([col.r, col.g, col.b], k * 3); tMix.set([rk, sn], k * 2);
  }
  tGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
  tGeo.setAttribute('aMix', new THREE.BufferAttribute(tMix, 2));
  // Relief that reads from far away: gullies darker, crests lighter, and ridges casting long shadows across distant slopes.
  const shade = new Float32Array(TW * TW);
  for (let iz = 0; iz < TW; iz++) for (let ix = 0; ix < TW; ix++) {
    const k = iz * TW + ix, x = tPos[k * 3], h = H[k], z = tPos[k * 3 + 2];
    const around = H[iz * TW + Math.max(ix - 1, 0)] + H[iz * TW + Math.min(ix + 1, TG)] + H[Math.max(iz - 1, 0) * TW + ix] + H[Math.min(iz + 1, TG) * TW + ix];
    const cav = Math.min(1.2, Math.max(0.6, 1 - (around - 4 * h) * 0.06));
    tCol[k * 3] *= cav; tCol[k * 3 + 1] *= cav; tCol[k * 3 + 2] *= cav;
    let lit = 1;
    const far = shadowBake(x, z);                                  // 0 where the sun's live shadows reach, 1 where they don't
    if (far > 0) for (let t = 20; t < 1400; t += 22) {            // walk toward the sun; does a ridge get in the way?
      const px = x + sunDir.x * t, pz = z + sunDir.z * t;
      if (Math.abs(px) > TS / 2 || Math.abs(pz) > TS / 2) break;
      lit = Math.min(lit, (h + 3 + sunDir.y * t - meshH(px, pz)) / t * 10);
      if (lit <= 0) { lit = 0; break; }
    }
    shade[k] = 1 - far * 0.58 * (1 - lit);
  }
  tGeo.setAttribute('aShade', new THREE.BufferAttribute(shade, 1));
}
function speckleTex(size, base, spread, count) {
  const [c, g] = canvas2d(size, size);
  g.fillStyle = `rgb(${base},${base},${base})`; g.fillRect(0, 0, size, size);
  for (let i = 0; i < count; i++) {
    const l = base + (rnd() - 0.5) * spread | 0, s = 1 + rnd() * 3;
    g.fillStyle = `rgba(${l},${l},${l - 6},${0.3 + rnd() * 0.5})`; g.fillRect(rnd() * size, rnd() * size, s, s);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = MAX_ANISO;
  return t;
}
const rockMap = imgTex(imgRock, true);
const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: imgTex(imgGrass, true), normalMap: imgTex(imgGrassN), roughness: 1 });
terrainMat.onBeforeCompile = s => {      // grass on the flats, rock on the steeps, snow up high; a second, larger sample hides the tiling
  s.uniforms.uRock = { value: rockMap }; s.uniforms.uSunAmt = uSunAmt;
  s.vertexShader = 'attribute vec2 aMix; attribute float aShade; varying vec2 vMix; varying float vShade;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vMix = aMix; vShade = aShade;');
  s.fragmentShader = 'uniform sampler2D uRock; uniform float uSunAmt; varying vec2 vMix; varying float vShade;\n' + s.fragmentShader.replace('#include <map_fragment>', `
    vec3 gc = mix(texture2D(map, vMapUv).rgb, texture2D(map, vMapUv * 0.137).rgb, 0.15);
    gc = mix(gc, vec3(gc.g * 0.6, gc.g * 1.05, gc.g * 0.35), 0.4);                       // lean the bare ground toward the grass colour, so the meadow's edge doesn't show
    vec3 r1 = texture2D(uRock, vMapUv * 0.3).rgb, r2 = texture2D(uRock, vMapUv * 0.041).rgb, r3 = texture2D(uRock, vMapUv * 0.009).rgb;
    float l2 = dot(r2, vec3(0.333)), l3 = dot(r3, vec3(0.333));
    vec3 rc = mix(r1, r2, 0.4) * (0.35 + l2 * 1.2 + l3 * 1.6);                          // light and dark bands across whole rock faces
    float rockAmt = smoothstep(0.3, 0.7, vMix.x + (l2 - 0.3) * 0.9);                     // ragged edges where grass gives way to rock
    float snowAmt = smoothstep(0.35, 0.65, vMix.y + (l3 - 0.3) * 0.8);
    diffuseColor.rgb *= mix(mix(gc, rc, rockAmt), ${LOOK.snow ? 'vec3(0.66, 0.70, 0.78)' : 'vec3(0.92)'}, snowAmt) * mix(1., vShade, uSunAmt);`);
};
const terrain = new THREE.Mesh(tGeo, terrainMat);
terrain.receiveShadow = true; terrain.castShadow = true;
scene.add(terrain);

/* ---------- road ---------- */
const TILES = Math.round(LEN / 12);
function strip(offA, dyA, offB, dyB, uA, uB, vTiles) {
  const pos = new Float32Array((N + 1) * 6), uv = new Float32Array((N + 1) * 4), idx = new Uint32Array(N * 6);
  for (let i = 0; i <= N; i++) {
    const j = roadIndex(i), p = P[j], r = R[j];
    pos.set([p.x + r.x * offA, p.y + dyA, p.z + r.z * offA, p.x + r.x * offB, p.y + dyB, p.z + r.z * offB], i * 6);
    uv.set([uA, i / N * vTiles, uB, i / N * vTiles], i * 4);
    if (i < N) idx.set([2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2], i * 6);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  return g;
}
function asphaltTex() {
  const W = 1024, Hh = 2048, [c, g] = canvas2d(W * 2, Hh * 2);
  g.scale(2, 2);
  for (let x = 0; x < W; x += 439) for (let y = 0; y < Hh; y += 512) g.drawImage(imgAsphalt, x, y, 439, 512);   // 3 m scan tiles
  g.fillStyle = 'rgba(8,8,12,0.22)'; g.fillRect(0, 0, W, Hh);                                                     // damp
  for (const x of [0.2, 0.36, 0.64, 0.8]) {            // darker wheel tracks
    const gr = g.createLinearGradient((x - 0.06) * W, 0, (x + 0.06) * W, 0);
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.5, 'rgba(0,0,0,0.17)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect((x - 0.06) * W, 0, 0.12 * W, Hh);
  }
  for (let i = 0; i < 3; i++) {                        // repair patches
    const w = 120 + rnd() * 200, h = 200 + rnd() * 400;
    g.fillStyle = 'rgba(18,18,20,0.13)'; g.fillRect(rnd() * (W - w), rnd() * (Hh - h), w, h);
  }
  g.lineCap = 'round';
  for (let i = 0; i < 14; i++) {                       // cracks
    let x = rnd() * W, y = rnd() * Hh, a = rnd() * 6.28;
    g.strokeStyle = 'rgba(10,10,12,0.75)'; g.lineWidth = 1 + rnd() * 2; g.beginPath(); g.moveTo(x, y);
    for (let k = 0, n = 20 + rnd() * 50; k < n; k++) { a += (rnd() - 0.5) * 1.1; x += Math.cos(a) * 9; y += Math.sin(a) * 9; g.lineTo(x, y); }
    g.stroke();
  }
  g.fillStyle = 'rgba(224,220,206,0.92)';              // paint
  g.fillRect(36, 0, 16, Hh); g.fillRect(972, 0, 16, Hh); g.fillRect(505, 0, 14, Hh / 3);
  for (let i = 0; i < 6000; i++) {                     // worn paint
    const s = 1 + rnd() * 3;
    g.fillStyle = 'rgba(72,72,76,0.7)'; g.fillRect([36, 972, 505][i % 3] + rnd() * 16, rnd() * Hh, s, s * (1 + rnd() * 3));
  }
  if (LOOK.snow) {                                     // snow ploughed to the edges, slush between the wheel tracks
    for (const [x0, x1] of [[0, 150], [W, W - 150]]) {
      const gr = g.createLinearGradient(x0, 0, x1, 0);
      gr.addColorStop(0, 'rgba(226,232,242,1)'); gr.addColorStop(0.45, 'rgba(214,222,234,0.85)'); gr.addColorStop(1, 'rgba(214,222,234,0)');
      g.fillStyle = gr; g.fillRect(Math.min(x0, x1), 0, 150, Hh);
    }
    for (let i = 0; i < 2600; i++) {
      const edge = rnd() < 0.7, x = edge ? (rnd() < 0.5 ? rnd() * 190 : W - rnd() * 190) : 440 + rnd() * 150, r = 3 + rnd() * (edge ? 16 : 9);
      g.fillStyle = `rgba(222,229,240,${edge ? 0.5 : 0.22})`; g.beginPath(); g.ellipse(x, rnd() * Hh, r, r * (1.5 + rnd() * 2.5), 0, 0, 6.283); g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = MAX_ANISO;
  return t;
}
function wetTex() {   // roughness: mostly damp, with glassy standing water in the ruts and at the edges
  const S = 512, [c, g] = canvas2d(S, S);
  g.fillStyle = '#bdbdbd'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 26; i++) {
    const edge = rnd() < 0.7, x = (edge ? (rnd() < 0.5 ? 0.04 + rnd() * 0.2 : 0.76 + rnd() * 0.2) : rnd()) * S;
    const y = 70 + rnd() * (S - 140), r = 8 + rnd() * 20;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(70,70,70,0.9)'); gr.addColorStop(0.4, 'rgba(70,70,70,0.6)'); gr.addColorStop(1, 'rgba(70,70,70,0)');
    g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapT = THREE.RepeatWrapping; t.anisotropy = MAX_ANISO;
  t.repeat.set(1, Math.round(TILES / 3) / TILES);
  return t;
}
const asphaltMap = asphaltTex();
const asphaltNormal = imgTex(imgAsphaltN); asphaltNormal.repeat.set(7 / 3, 4);
const road = new THREE.Mesh(strip(-roadHalfWidth, 0, roadHalfWidth, 0, 0, 1, TILES),
  new THREE.MeshStandardMaterial({ map: asphaltMap, roughnessMap: wetTex(), roughness: 1, metalness: 0, normalMap: asphaltNormal, normalScale: new THREE.Vector2(1.2, 1.2), envMapIntensity: 1 }));
road.receiveShadow = true;
scene.add(road);
road.material.onBeforeCompile = s => {      // rain rings: each small cell of road gets a ripple that spreads and fades
  s.uniforms.uTime = uTime; s.uniforms.uRain = rainU.uRain;
  s.vertexShader = 'varying vec3 vWp;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vWp = (modelMatrix * vec4(transformed, 1.)).xyz;');
  s.fragmentShader = `uniform float uTime, uRain; varying vec3 vWp;
    vec2 rip(vec2 p, float t){
      vec2 i = floor(p), f = fract(p) - 0.5;
      float h1 = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453), h2 = fract(h1 * 57.31 + 0.37);
      float life = fract(t * (0.7 + h2 * 0.6) + h1 * 7.);
      vec2 d = f - (vec2(h1, h2) - 0.5) * 0.24; float r = length(d) + 1e-4, R = life * 0.36;
      return d / r * sin((r - R) * 60.) * exp(-pow((r - R) * 14., 2.)) * (1. - life);
    }
  ` + s.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
    if (uRain > 0.01) {
      vec2 rp = rip(vWp.xz * 3.2, uTime) + rip(vWp.xz * 2.1 + 13.7, uTime * 0.9 + 3.);
      normal = normalize(normal + (viewMatrix * vec4(rp.x, 0., rp.y, 0.)).xyz * 0.5 * uRain * smoothstep(40., 8., length(vViewPosition)));
    }`);
};

function shoulderTex() {
  const [c, g] = canvas2d(512, 512);
  g.drawImage(imgGravel, 0, 0, 512, 512);
  const gr = g.createLinearGradient(0, 0, 512, 0);       // gravel at the road edge, overgrown further out
  gr.addColorStop(0, 'rgba(40,38,28,0.35)'); gr.addColorStop(0.3, 'rgba(46,58,24,0.8)'); gr.addColorStop(1, 'rgba(44,62,22,1)');
  g.fillStyle = gr; g.fillRect(0, 0, 512, 512);
  if (LOOK.snow) {                                     // a snowbank
    g.fillStyle = '#b4bccb'; g.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 1500; i++) { const l = 168 + rnd() * 40 | 0; g.fillStyle = `rgba(${l},${l + 5},${l + 16},0.5)`; g.fillRect(rnd() * 512, rnd() * 512, 2 + rnd() * 10, 2 + rnd() * 6); }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = MAX_ANISO;
  return t;
}
const shoulderMat = new THREE.MeshStandardMaterial({ map: shoulderTex(), roughness: 1 });
const shoulderWidth = 6.8, shoulderDrop = 0.72;
for (const g of [strip(-shoulderWidth, -shoulderDrop, -roadHalfWidth, 0.005, 1, 0, LEN / 5),
                 strip(roadHalfWidth, 0.005, shoulderWidth, -shoulderDrop, 0, 1, LEN / 5)]) {
  const m = new THREE.Mesh(g, shoulderMat); m.receiveShadow = true; scene.add(m);
}

// A lower hairpin can cut the ground away beneath an upper shoulder. Close the
// exposed roadbed down to the terrain so it also reads as solid from below.
{
  const positions = [], uvs = [], indices = [];
  for (const side of [-1, 1]) {
    const edge = P.map((p, i) => {
      const v = p.clone().addScaledVector(R[i], side * shoulderWidth);
      v.y -= shoulderDrop;
      return v;
    });
    for (let i = 0; i < N; i++) {
      const a = edge[i], b = edge[roadIndex(i + 1)];
      // The minimum corner height bounds every terrain triangle the edge crosses.
      let floor = Infinity;
      for (let z = groundCell(Math.min(a.z, b.z)); z <= groundCell(Math.max(a.z, b.z)); z++) {
        for (let x = groundCell(Math.min(a.x, b.x)); x <= groundCell(Math.max(a.x, b.x)); x++) {
          const k = z * TW + x;
          floor = Math.min(floor, H[k], H[k + 1], H[k + TW], H[k + TW + 1]);
        }
      }
      if (floor >= Math.max(a.y, b.y)) continue;
      const base = positions.length / 3, bottom = Math.min(floor, a.y, b.y) - 0.05;
      positions.push(a.x, a.y, a.z, a.x, bottom, a.z, b.x, b.y, b.z, b.x, bottom, b.z);
      const u = i * LEN / N / 4, v = (i + 1) * LEN / N / 4;
      uvs.push(u, a.y / 4, u, bottom / 4, v, b.y / 4, v, bottom / 4);
      if (side > 0) indices.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
      else indices.push(base, base + 2, base + 1, base + 2, base + 3, base + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices); g.computeVertexNormals();
  const roadbed = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: rockMap, roughness: 1, side: THREE.DoubleSide }));
  roadbed.receiveShadow = true; scene.add(roadbed);
}

/* ---------- grass along the verge (chunks, only the near ones are drawn) ---------- */
function grassTex() {
  const palette = LOOK.grassPalette || ['#23360f', '#5b7824', '#cdb968', '#90a43c'];
  const [c, g] = canvas2d(256, 256);
  for (let i = 0; i < 36; i++) {
    const x = 20 + rnd() * 216, h = 110 + rnd() * 140, lean = (rnd() - 0.5) * 90, w = 5 + rnd() * 5;
    const gr = g.createLinearGradient(0, 256, 0, 256 - h);
    gr.addColorStop(0, palette[0]); gr.addColorStop(0.6, palette[1]); gr.addColorStop(1, rnd() < 0.45 ? palette[2] : palette[3]);
    g.fillStyle = gr; g.beginPath(); g.moveTo(x - w / 2, 256);
    g.quadraticCurveTo(x + lean * 0.3, 256 - h * 0.6, x + lean, 256 - h);
    g.quadraticCurveTo(x + lean * 0.3 + w * 0.4, 256 - h * 0.6, x + w / 2, 256); g.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
const tuftGeo = (() => {
  const parts = [0, 1, 2, 3].map(k => new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0).rotateY(k * Math.PI / 2));
  const g = mergeGeometries(parts), n = g.attributes.normal;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);    // light it like the ground it grows from
  return g;
})();
const grassMat = new THREE.MeshStandardMaterial({ map: grassTex(), alphaTest: 0.45, roughness: 1 });
grassMat.onBeforeCompile = s => {
  s.uniforms.uTime = uTime;
  s.vertexShader = 'uniform float uTime;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
    #ifdef USE_INSTANCING
      vec4 wp = instanceMatrix * vec4(0., 0., 0., 1.);
      float w = sin(uTime * 1.7 + wp.x * 0.35 + wp.z * 0.27) * 0.16 + sin(uTime * 3.3 + wp.x * 1.3) * 0.05;
      transformed.x += w * uv.y; transformed.z += w * 0.6 * uv.y;
    #endif`);
};
const chunks = [];
{
  const PER = 40, COUNT = 7000, m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new V3(0, 1, 0), sc = new V3(), ps = new V3(), col = new THREE.Color();
  const build = c0 => {
    const mesh = new THREE.InstancedMesh(tuftGeo, grassMat, COUNT);
    let planted = 0;
    for (let k = 0; k < COUNT; k++) {
      const i = c0 + Math.floor(rnd() * PER), side = rnd() < 0.5 ? -1 : 1, d = 3.55 + Math.pow(rnd(), 1.6) * 12.5, j = (rnd() - 0.5) * 1.5;
      const x = P[i].x + R[i].x * side * d + T[i].x * j, z = P[i].z + R[i].z * side * d + T[i].z * j;
      if (tuftTouchesRoad(x, z)) continue;
      const y = meshH(x, z);
      const tall = 0.28 + rnd() * 0.5 + (d > 5 ? rnd() * 0.25 : 0);
      ps.set(x, y - 0.03, z); q.setFromAxisAngle(up, rnd() * 6.283); sc.set(0.5 + rnd() * 0.5, tall, 0.5 + rnd() * 0.5);
      mesh.setMatrixAt(planted, m4.compose(ps, q, sc));
      mesh.setColorAt(planted++, col.setHSL(0.19 + rnd() * 0.07, 0.25 + rnd() * 0.25, 0.5 + rnd() * 0.25));
    }
    mesh.count = planted;
    mesh.frustumCulled = false; mesh.receiveShadow = true; scene.add(mesh);
    return mesh;
  };
  if (LOOK.grass) for (let c0 = 0; c0 + PER <= N; c0 += PER) chunks.push({ c: P[c0 + PER / 2], mesh: null, build: () => build(c0) });
}

/* ---------- meadow: a field of grass that travels with the rider and reads the terrain's height ---------- */
// The blades are sown here; what they read about the ground (uField) is filled in once the route's scenery is placed,
// because the scenery can mark ground where the grass is grazed short or cut (ctx.stamp).
const uField = { value: null };
{
  const S = 260, COUNT = 260000, inst = new Float32Array(COUNT * 4), tall = new Float32Array(COUNT), tint = new Float32Array(COUNT * 3), col = new THREE.Color();
  for (let i = 0; i < COUNT; i++) {
    inst.set([rnd() * S, rnd() * S, rnd() * 6.283, 0.6 + rnd() * 0.6], i * 4);
    tall[i] = 0.3 + rnd() * 0.6;
    col.setHSL(0.17 + rnd() * 0.09, 0.25 + rnd() * 0.25, 0.45 + rnd() * 0.25); tint.set([col.r, col.g, col.b], i * 3);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = tuftGeo.index;
  for (const a of ['position', 'normal', 'uv']) geo.setAttribute(a, tuftGeo.attributes[a]);
  geo.setAttribute('aInst', new THREE.InstancedBufferAttribute(inst, 4));
  geo.setAttribute('aTall', new THREE.InstancedBufferAttribute(tall, 1));
  geo.setAttribute('color', new THREE.InstancedBufferAttribute(tint, 3));
  geo.instanceCount = COUNT;
  const mat = new THREE.MeshStandardMaterial({ map: grassMat.map, alphaTest: 0.45, roughness: 1, vertexColors: true });
  mat.onBeforeCompile = s => {
    Object.assign(s.uniforms, { uTime, uField, uMeadowC: uMeadow });
    s.vertexShader = 'uniform float uTime; uniform vec2 uMeadowC; uniform sampler2D uField; attribute vec4 aInst; attribute float aTall;\n' + s.vertexShader
      .replace('#include <color_vertex>', `
      vec2 wxz = mod(aInst.xy - uMeadowC, ${S.toFixed(1)}) - ${(S / 2).toFixed(1)} + uMeadowC;   // wrap around a point ahead of the rider
      vec2 gf = (wxz + ${(TS / 2).toFixed(1)}) / ${TC.toFixed(1)};
      ivec2 gi = clamp(ivec2(floor(gf)), ivec2(0), ivec2(${TG - 1}));
      vec2 gu = clamp(gf - vec2(gi), 0., 1.);
      vec4 fa = texelFetch(uField, gi, 0), fb = texelFetch(uField, gi + ivec2(0, 1), 0), fc = texelFetch(uField, gi + ivec2(1, 1), 0), fd = texelFetch(uField, gi + ivec2(1, 0), 0);
      vec4 fl = gu.x + gu.y <= 1. ? fa + (fd - fa) * gu.x + (fb - fa) * gu.y : fc + (fb - fc) * (1. - gu.x) + (fd - fc) * (1. - gu.y);
      #include <color_vertex>
      vColor.rgb *= mix(vec3(0.8, 0.95, 0.7), vec3(1.3, 1.15, 0.75), fl.w) * 1.15;                 // same green-to-dry tint as the ground beneath`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
      objectNormal = normalize(vec3(fa.x - fd.x, ${TC.toFixed(1)}, fa.x - fb.x));                  // take the hillside's light, not a flat field's`)
      .replace('#include <begin_vertex>', `
      vec2 dc = abs(wxz - uMeadowC);
      float keep = (1. - smoothstep(${(S * 0.36).toFixed(1)}, ${(S * 0.48).toFixed(1)}, max(dc.x, dc.y)))
                 * smoothstep(12.5, 16.5, fl.y) * (1. - smoothstep(0.15, 0.5, fl.z));        // thin out far away, off the road, off the rock
      float cs = cos(aInst.z), sn = sin(aInst.z);
      vec3 loc = vec3(position.x * aInst.w, position.y * aTall, position.z * aInst.w);
      loc.xz = vec2(cs * loc.x - sn * loc.z, sn * loc.x + cs * loc.z);
      float wv = sin(uTime * 1.7 + wxz.x * 0.35 + wxz.y * 0.27) * 0.16 + sin(uTime * 3.3 + wxz.x * 1.3) * 0.05;
      loc.x += wv * uv.y; loc.z += wv * 0.6 * uv.y;
      vec3 transformed = vec3(wxz.x, fl.x - 0.03, wxz.y) + loc * keep;`);
  };
  const meadow = new THREE.Mesh(geo, mat);
  meadow.frustumCulled = false; meadow.receiveShadow = true; meadow.visible = LOOK.grass; scene.add(meadow);
}

/* ---------- scenery kit: pieces any route's scenery() can use, through ctx ---------- */
const stamps = [];                     // patches where the meadow is grazed short or cut to stubble
const lights = { p: [], c: [] };       // glowing points (fairy lights, lamps): positions and colours, three numbers each
function tintGround(x, z, r, c) {      // recolour the ground around a point; c multiplies the grass colour ([1, 1, 1] leaves it)
  const i0 = Math.round((x + TS / 2) / TC), j0 = Math.round((z + TS / 2) / TC), n = Math.ceil(r / TC);
  for (let j = j0 - n; j <= j0 + n; j++) for (let i = i0 - n; i <= i0 + n; i++) {
    if (i < 0 || j < 0 || i > TG || j > TG) continue;
    const k = j * TW + i, f = smooth(r, r * 0.6, Math.hypot(tPos[k * 3] - x, tPos[k * 3 + 2] - z));
    for (let a = 0; a < 3; a++) tCol[k * 3 + a] += (c[a] - tCol[k * 3 + a]) * f;
  }
}
// Trees: pick a kind (pine or broadleaf), then plant it at a list of [x, y, z] spots. They sway in the wind and cast shadows.
const trees = (() => {
  const material = map => {
    const m = new THREE.MeshStandardMaterial({ map, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.9 });
    m.onBeforeCompile = s => {
      s.uniforms.uTime = uTime;
      s.vertexShader = 'uniform float uTime;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 wp = instanceMatrix * vec4(0., 0., 0., 1.);
          transformed.x += sin(uTime * 1.1 + wp.x * 0.13 + wp.z * 0.09) * 0.022 * position.y;
          transformed.z += sin(uTime * 0.9 + wp.z * 0.11) * 0.016 * position.y;
        #endif`);
      s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>',
        THREE.ShaderChunk.normal_fragment_begin.replace(/gl_FrontFacing \? 1\.0 : - ?1\.0/, '1.0'));
    };
    return m;
  };
  const geometry = (pos, uv, nrm, idx) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setIndex(idx);
    return g;
  };
  return {
    pine({ snow = false } = {}) {      // a trunk plus whorls of needle cards; snow: snow lying along each bough
      const [bc, bg] = canvas2d(256, 256);
      bg.lineCap = 'round';
      bg.strokeStyle = '#2a1d12'; bg.lineWidth = 5; bg.beginPath(); bg.moveTo(0, 128); bg.lineTo(240, 128); bg.stroke();
      for (let x = 4; x < 250; x += 2.2) {
        const reach = Math.pow(1 - x / 262, 0.55) * 112 * (0.55 + rnd() * 0.45);
        for (const sgn of [-1, 1]) {
          const l = 18 + rnd() * 30 | 0;
          bg.strokeStyle = `rgb(${l * 0.75 | 0},${l + 22},${l * 0.5 | 0})`; bg.lineWidth = 1.6 + rnd() * 2.2;
          bg.beginPath(); bg.moveTo(x, 128);
          bg.quadraticCurveTo(x + reach * 0.25, 128 + sgn * reach * 0.6, x + reach * 0.5 + rnd() * 8, 128 + sgn * reach); bg.stroke();
        }
      }
      if (snow) {                                          // heavier on the upper side, green showing at the tips
        const edge = (x, k) => Math.pow(1 - x / 262, 0.55) * 112 * k;
        for (const [k, al] of [[0.62, 0.5], [0.46, 0.6], [0.3, 0.8]]) {
          bg.fillStyle = `rgba(232,238,250,${al})`; bg.beginPath(); bg.moveTo(0, 128);
          for (let x = 0; x <= 250; x += 5) bg.lineTo(x, 128 - edge(x, k) * (0.85 + rnd() * 0.3));
          for (let x = 250; x >= 0; x -= 5) bg.lineTo(x, 128 + edge(x, k * 0.6) * (0.8 + rnd() * 0.4));
          bg.fill();
        }
        for (let i = 0; i < 260; i++) { const x = rnd() * 246; bg.fillStyle = 'rgba(236,241,252,0.7)'; bg.beginPath(); bg.ellipse(x, 128 + (rnd() - 0.62) * edge(x, 1.5), 2 + rnd() * 5, 2 + rnd() * 4, 0, 0, 6.283); bg.fill(); }
      }
      const boughMap = new THREE.CanvasTexture(bc); boughMap.colorSpace = THREE.SRGBColorSpace; boughMap.anisotropy = 4;
      const pos = [], uv = [], nrm = [], idx = [];
      const card = (a, y, L, W, droop, vertical) => {
        const ca = Math.cos(a), sa = Math.sin(a), cd = Math.cos(droop), sd = Math.sin(droop), base = pos.length / 3;
        for (const [x, w] of [[0, -0.5], [1, -0.5], [1, 0.5], [0, 0.5]]) {
          const yy = vertical ? w * W : 0, zz = vertical ? 0 : w * W, xx = x * L + 0.05;
          const rad = xx * cd + yy * sd, upv = -xx * sd + yy * cd;
          pos.push(rad * ca - zz * sa, y + upv, rad * sa + zz * ca); uv.push(x, w + 0.5);
          nrm.push(ca * 0.75, 0.66, sa * 0.75);            // soft, outward-and-up shading
        }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      };
      for (let k = 0; k < 15; k++) {
        const t = k / 14, y = 2.0 + t * 8.6, L = 2.9 * Math.pow(1 - t, 0.85) + 0.4, droop = 0.5 - t * 1.1, a0 = rnd() * 6.28;
        for (let b = 0; b < 5; b++) {
          const a = a0 + b * 1.2566 + (rnd() - 0.5) * 0.5, l = L * (0.8 + rnd() * 0.35);
          card(a, y + (rnd() - 0.5) * 0.3, l, l * 0.62, droop, false);
          card(a, y + (rnd() - 0.5) * 0.3, l, l * 0.5, droop, true);
        }
      }
      return { geo: geometry(pos, uv, nrm, idx), mat: material(boughMap), trunk: new THREE.CylinderGeometry(0.04, 0.25, 10.8, 6).translate(0, 5.4, 0) };
    },
    broadleaf() {                      // English broadleaf: a rounded crown made of leaf cards
      const pos = [], uv = [], nrm = [], idx = [];
      const [lc, lg] = canvas2d(256, 256);
      for (let i = 0; i < 760; i++) {
        const a = rnd() * 6.283, r = Math.sqrt(rnd()) * 116, l = 20 + rnd() * 42 | 0;
        lg.fillStyle = `rgb(${l * 0.8 | 0},${l + 30},${l * 0.42 | 0})`;
        lg.beginPath(); lg.ellipse(128 + Math.cos(a) * r, 128 + Math.sin(a) * r * 0.88, 5 + rnd() * 7, 3 + rnd() * 4, rnd() * 3.14, 0, 6.283); lg.fill();
      }
      const leafMap = new THREE.CanvasTexture(lc); leafMap.colorSpace = THREE.SRGBColorSpace; leafMap.anisotropy = 4;
      const C = new V3(0, 7, 0), quad = corners => {
        const base = pos.length / 3;
        corners.forEach(([x, y, z], k) => {
          pos.push(x, y, z); uv.push(k === 0 || k === 3 ? 0 : 1, k < 2 ? 0 : 1);
          const n = new V3(x, y + 1.5, z).sub(C).normalize(); nrm.push(n.x, n.y, n.z);       // shade it like a ball, not a set of cards
        });
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      };
      for (const a of [0, 1.047, 2.094]) { const cx = Math.cos(a) * 4.2, cz = Math.sin(a) * 4.2; quad([[-cx, 3.2, -cz], [cx, 3.2, cz], [cx, 10.8, cz], [-cx, 10.8, -cz]]); }
      for (const y of [5.6, 8.2]) quad([[-3.7, y, -3.7], [3.7, y, -3.7], [3.7, y, 3.7], [-3.7, y, 3.7]]);
      return { geo: geometry(pos, uv, nrm, idx), mat: material(leafMap), trunk: new THREE.CylinderGeometry(0.16, 0.3, 5.2, 6).translate(0, 2.6, 0) };
    },
    // each(x, y, z, size, scale), if given, is called for every tree as it is placed, e.g. to hang lights on it
    plant(kind, spots, each) {
      const fol = new THREE.InstancedMesh(kind.geo, kind.mat, spots.length);
      const trunk = new THREE.InstancedMesh(kind.trunk, new THREE.MeshStandardMaterial({ color: 0x33251a, roughness: 1 }), spots.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new V3(0, 1, 0), sc = new V3(), ps = new V3(), col = new THREE.Color();
      spots.forEach(([x, y, z], i) => {
        const s = 0.9 + rnd() * 0.9;
        ps.set(x, y - 0.3, z); q.setFromAxisAngle(up, rnd() * 6.283); sc.set(s * (0.85 + rnd() * 0.3), s, s * (0.85 + rnd() * 0.3));
        m4.compose(ps, q, sc); fol.setMatrixAt(i, m4); trunk.setMatrixAt(i, m4);
        if (each) each(x, y, z, s, sc);
        fol.setColorAt(i, col.setRGB(0.7 + rnd() * 0.3, 0.75 + rnd() * 0.25, 0.6 + rnd() * 0.3));
      });
      for (const m of [fol, trunk]) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; scene.add(m); }
      st0.trees = (st0.trees || 0) + spots.length;
      return { fol, trunk };
    },
  };
})();
Object.assign(ctx, {
  meshH, H, TS, TC, TG, TW, tPos, tCol, lights, trees, tintGround,
  stamp: (x, z, r, amt = 0.4) => stamps.push({ x, z, r, amt }),     // amt: 0 leaves the grass, 0.5 and up clears it
});

/* ---------- the route's own scenery: woods, buildings, animals, smoke… ---------- */
if (route.scenery) route.scenery(ctx);

{
  // now the meadow can read the ground: per terrain vertex its height, distance to road, rock/snow, dryness
  const data = new Float32Array(TW * TW * 4), mix = tGeo.attributes.aMix.array;
  for (let k = 0; k < TW * TW; k++) {
    const nr = nearRoad(tPos[k * 3], tPos[k * 3 + 2]);
    const meadowDistance = pavedVertices[k] ? 0 : nr ? Math.min(nr.d, 100) : 100;
    data.set([H[k], meadowDistance, Math.max(mix[k * 2], mix[k * 2 + 1]), smooth(0.3, 0.7, fbm(tPos[k * 3] / 45, tPos[k * 3 + 2] / 45, 3))], k * 4);
  }
  for (const s of stamps) {            // grazed pasture and stubble: shorter grass, or none
    const i0 = Math.round((s.x + TS / 2) / TC), j0 = Math.round((s.z + TS / 2) / TC), n = Math.ceil(s.r / TC);
    for (let j = j0 - n; j <= j0 + n; j++) for (let i = i0 - n; i <= i0 + n; i++) {
      if (i < 0 || j < 0 || i > TG || j > TG) continue;
      const k = j * TW + i; data[k * 4 + 2] = Math.max(data[k * 4 + 2], s.amt * smooth(s.r, s.r * 0.55, Math.hypot(tPos[k * 3] - s.x, tPos[k * 3 + 2] - s.z)));
    }
  }
  uField.value = new THREE.DataTexture(data, TW, TW, THREE.RGBAFormat, THREE.FloatType); uField.value.needsUpdate = true;
  if (stamps.length) st0.spots = stamps.map(s => [Math.round(s.x), Math.round(s.z), s.amt]);
}

if (lights.p.length) {     // every light is one glowing point; bright enough to bloom
  const g = new THREE.BufferGeometry(), n = lights.p.length / 3, ph = new Float32Array(n);
  for (let i = 0; i < n; i++) ph[i] = rnd();
  g.setAttribute('position', new THREE.Float32BufferAttribute(lights.p, 3)); g.setAttribute('aCol', new THREE.Float32BufferAttribute(lights.c, 3)); g.setAttribute('aPh', new THREE.BufferAttribute(ph, 1));
  const glow = new THREE.Points(g, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime, uPx },
    vertexShader: `uniform float uTime, uPx; attribute vec3 aCol; attribute float aPh; varying vec3 vCol;
      void main(){
        vec4 mv = viewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * mv;
        float d = -mv.z, tw = 0.8 + 0.2 * sin(uTime * (1.2 + aPh * 2.5) + aPh * 40.);
        float px = 0.62 * uPx / d; gl_PointSize = clamp(px, 3., 30.);
        vCol = aCol * tw * (1. - smoothstep(450., 1100., d)) * min(1., px / 3.);
      }`,
    fragmentShader: 'varying vec3 vCol; void main(){ float r = length(gl_PointCoord - 0.5); gl_FragColor = vec4(vCol * (pow(smoothstep(0.5, 0.0, r), 2.) * 5. + smoothstep(0.2, 0.0, r) * 30.), 1.); }'
  }));
  glow.frustumCulled = false; glow.renderOrder = 4; scene.add(glow);
  st0.lights = n;
}

/* ---------- clouds and dust motes ---------- */
const hazeLum = (hazeCol.r + hazeCol.g + hazeCol.b) / 3;
{
  const clouds = new THREE.Mesh(new THREE.PlaneGeometry(30000, 30000).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uTime, uCloud, uLid, uSun: { value: sunFlat }, uHaze: uCloudHaze, uLit: uCloudLit, uDark: uCloudDark },
    vertexShader: 'varying vec3 vW; void main(){ vW = (modelMatrix * vec4(position, 1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }',
    fragmentShader: `
      uniform float uTime, uCloud, uLid; uniform vec3 uSun, uHaze, uLit, uDark; varying vec3 vW;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
        return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
      float fbm(vec2 p){ float s = 0., a = 0.5; for (int i = 0; i < 6; i++) { s += a * n(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
      float dens(vec2 p){ return smoothstep(0.46, 0.8, fbm(p)); }
      void main(){
        vec2 p = vW.xz * 0.00034 + uTime * 0.004;
        float d = dens(p), d2 = dens(p + uSun.xz * 0.07);
        vec3 col = mix(uDark, uLit, clamp(0.5 + (d - d2) * 1.7, 0., 1.));     // sun-side edges glow
        float fade = 1. - smoothstep(3200., 8500., length(vW.xz - cameraPosition.xz));
        gl_FragColor = vec4(mix(uHaze, col, 0.25 + 0.75 * fade), d * fade * 0.92 * uCloud * mix(1., smoothstep(0.25, 0.6, (vW.y - cameraPosition.y) / length(vW - cameraPosition)), uLid));
      }`
  }));
  clouds.position.y = 1400; clouds.frustumCulled = false; clouds.renderOrder = 2; scene.add(clouds);

  const n = 700, a = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) a[i] = rnd() * 40;
  const mg = new THREE.BufferGeometry(); mg.setAttribute('position', new THREE.BufferAttribute(a, 3));
  const motes = new THREE.Points(mg, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime, uMote, uCol: { value: new V3(2.4, 1.8, 1.1).multiplyScalar(hazeLum) } },
    vertexShader: `uniform float uTime; varying float vA;
      void main(){
        vec3 p = position + vec3(sin(uTime * 0.3 + position.y) * 0.6, uTime * 0.08, cos(uTime * 0.25 + position.x) * 0.6);
        p = mod(p - cameraPosition, 40.) - 20. + cameraPosition;                // the cloud of motes travels with the rider
        vec4 mv = viewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv;
        float d = -mv.z; gl_PointSize = clamp(60. / d, 1., 4.);
        vA = smoothstep(20., 12., d) * smoothstep(0.6, 3., d);
      }`,
    fragmentShader: 'uniform vec3 uCol; uniform float uMote; varying float vA; void main(){ float r = length(gl_PointCoord - 0.5); gl_FragColor = vec4(uCol, smoothstep(0.5, 0.1, r) * vA * 0.12 * uMote); }'
  }));
  motes.frustumCulled = false; motes.renderOrder = 3; scene.add(motes);
}

/* ---------- weather ---------- */
// An overcast lid: a dome that greys out the clear sky by a chosen amount.
const dome = new THREE.Mesh(new THREE.SphereGeometry(8000, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, transparent: true, depthWrite: false,
  uniforms: { uH: { value: new V3() }, uZ: { value: new V3() }, uA: { value: 0 }, uPaint: { value: 0 }, uGain: { value: hazeLum * 1.5 }, uTime },
  vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: `uniform vec3 uH, uZ; uniform float uA, uPaint, uGain, uTime; varying vec3 vDir;
    float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
      return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
    float fbm(vec2 p){ float s = 0., a = 0.5; for (int i = 0; i < 5; i++) { s += a * n(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
    vec3 starry(vec3 d){                                  // a night sky in thick, flowing strokes, after Van Gogh
      vec2 p = d.xz / (1.15 + d.y) * 1.6;
      float t = uTime * 0.03;
      vec2 q = p - vec2(0.25, -0.35); float r = length(q), tw = 2.6 * exp(-r * r * 6.);       // the great swirl
      p = mat2(cos(tw), -sin(tw), sin(tw), cos(tw)) * q + vec2(0.25, -0.35);
      vec2 w = vec2(fbm(p * 1.6 + t), fbm(p * 1.6 + 5.2 - t));
      float f = fbm(p * 2.2 + w * 2.4), band = 0.5 + 0.5 * sin(f * 46. + w.x * 6.);           // bands of paint along the flow
      vec3 col = mix(vec3(0.03, 0.07, 0.28), vec3(0.10, 0.25, 0.72), band);
      col = mix(col, vec3(0.45, 0.62, 0.9), smoothstep(0.62, 0.9, fbm(p * 3.1 - w * 2.)) * band);
      for (int i = 0; i < 11; i++) {                      // stars as glowing discs with rings
        vec2 s = vec2(h(vec2(float(i), 1.7)), h(vec2(float(i), 9.1))) * 2.6 - 1.3;
        float dd = length(p - s), rad = 0.07 + 0.06 * h(vec2(float(i), 4.));
        col = mix(col, vec3(1., 0.85, 0.25) * (0.6 + 0.4 * sin(dd * 160. - uTime * 1.5)), exp(-dd * dd / (rad * rad)) * 0.85);
        col += vec3(1., 0.95, 0.6) * smoothstep(rad * 0.28, 0., dd);
      }
      vec2 m = p - vec2(-0.85, 0.6); float md = length(m);                                     // a crescent moon in its halo
      col = mix(col, vec3(1., 0.8, 0.2) * (0.65 + 0.35 * sin(md * 120. - uTime)), exp(-md * md / 0.035) * 0.9);
      col += vec3(1.2, 0.9, 0.3) * smoothstep(0.075, 0.06, md) * smoothstep(0.05, 0.065, length(m - vec2(0.03, 0.012)));
      return col;
    }
    void main(){
      vec3 col = mix(uH, uZ, smoothstep(0.2, 0.9, vDir.y));
      if (uPaint > 0.01) col = mix(col, starry(normalize(vDir)) * uGain, uPaint);
      gl_FragColor = vec4(col, uA);
    }`
}));
dome.renderOrder = 1; dome.frustumCulled = false; scene.add(dome);

// Rain: short streaks in a box that travels with the rider; they slant against your speed.
const rainU = { uTime, uRain: { value: 0 }, uVel: { value: new V3() }, uCol: { value: new V3(0.9, 0.95, 1).multiplyScalar(hazeLum) } };
const rainMesh = (() => {
  const n = 16000, a = new Float32Array(n * 6), e = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { const x = rnd() * 30, y = rnd() * 30, z = rnd() * 30; a.set([x, y, z, x, y, z], i * 6); e[i * 2 + 1] = 1; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a, 3)); g.setAttribute('aEnd', new THREE.BufferAttribute(e, 1));
  const m = new THREE.LineSegments(g, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: rainU,
    vertexShader: `uniform float uTime; uniform vec3 uVel; attribute float aEnd; varying float vA;
      void main(){
        vec3 fall = vec3(1.5, -13., 0.8);
        vec3 p = mod(position + fall * uTime - cameraPosition, 30.) - 15. + cameraPosition;
        p += (fall - uVel) * 0.03 * aEnd;
        vec4 mv = viewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv;
        vA = smoothstep(15., 9., -mv.z) * (1. - aEnd * 0.6);
      }`,
    fragmentShader: 'uniform vec3 uCol; uniform float uRain; varying float vA; void main(){ gl_FragColor = vec4(uCol, vA * 0.3 * uRain); }'
  }));
  m.frustumCulled = false; m.renderOrder = 3; m.visible = false; scene.add(m);
  return m;
})();

// Snow: soft flakes drifting down in a box that travels with the rider.
const uSnow = { value: 0 };
const snowMesh = (() => {
  const n = 9000, a = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) a[i] = rnd() * 40;
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3));
  const m = new THREE.Points(g, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uTime, uPx, uSnow, uCol: { value: new V3(1, 1.02, 1.08).multiplyScalar(hazeLum * 2.4) } },
    vertexShader: `uniform float uTime, uPx; varying float vA;
      void main(){
        vec3 p = position + vec3(sin(uTime * 0.6 + position.y * 1.7) * 0.5 + uTime * 0.45, -uTime * 1.5, cos(uTime * 0.5 + position.x * 1.3) * 0.5);
        p = mod(p - cameraPosition, 40.) - 20. + cameraPosition;
        vec4 mv = viewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv;
        float d = -mv.z; gl_PointSize = clamp(0.05 * uPx / d, 1.3, 9.);
        vA = smoothstep(20., 13., d) * smoothstep(0.4, 1.6, d);
      }`,
    fragmentShader: 'uniform vec3 uCol; uniform float uSnow; varying float vA; void main(){ float r = length(gl_PointCoord - 0.5); gl_FragColor = vec4(uCol, smoothstep(0.5, 0.15, r) * vA * 0.8 * uSnow); }'
  }));
  m.frustumCulled = false; m.renderOrder = 3; m.visible = false; scene.add(m);
  return m;
})();

const hz = [hazeCol.r, hazeCol.g, hazeCol.b], grey = (r, g, b) => [r * hazeLum, g * hazeLum, b * hazeLum];
const warmLit = grey(2.6, 1.75, 1.05), warmDark = grey(0.42, 0.45, 0.58);
const WEATHER = {
  golden:   { sun: 10,  sunCol: [1, 0.69, 0.44], hemi: 2.2, fog: 0.0007, fogCol: hz, dome: 0, domeH: hz, domeZ: hz,
              cloud: 1, cLit: warmLit, cDark: warmDark, mote: 1, rays: 1, rain: 0, rough: 1, tint: 1, ground: 1, paint: 0, expo: 0.33 },
  overcast: { sun: 1.5, sunCol: [1, 1, 1], hemi: 7, fog: 0.0008, fogCol: grey(0.8, 0.83, 0.88), dome: 1, domeH: grey(0.8, 0.83, 0.88), domeZ: grey(0.5, 0.53, 0.6),
              cloud: 1, cLit: grey(0.98, 1, 1.04), cDark: grey(0.5, 0.53, 0.6), mote: 0, rays: 0, rain: 0, rough: 0.9, tint: 0.9, ground: 0.95, paint: 0, expo: 0.5 },
  rain:     { sun: 0, sunCol: [1, 1, 1], hemi: 5.3, fog: 0.0016, fogCol: grey(0.5, 0.54, 0.6), dome: 1, domeH: grey(0.5, 0.54, 0.6), domeZ: grey(0.36, 0.39, 0.45),
              cloud: 1, cLit: grey(0.56, 0.6, 0.66), cDark: grey(0.3, 0.33, 0.39), mote: 0, rays: 0, rain: 1, rough: 0.32, tint: 0.55, ground: 0.72, paint: 0, expo: 0.5 },
  mist:     { sun: 5,   sunCol: [1, 0.8, 0.6], hemi: 2.6, fog: 0.0075, fogCol: hz.map(v => v * 0.95), dome: 0.6, domeH: hz, domeZ: hz.map(v => v * 0.8),
              cloud: 0.3, cLit: warmLit, cDark: warmDark, mote: 1, rays: 1.8, rain: 0, rough: 0.7, tint: 0.85, ground: 0.95, paint: 0, expo: 0.33 },
  starry:   { sun: 5, sunCol: [1, 0.93, 0.74], hemi: 3.2, fog: 0.0005, fogCol: grey(0.16, 0.26, 0.52), dome: 1, domeH: grey(0.16, 0.26, 0.52), domeZ: grey(0.05, 0.1, 0.4),
              cloud: 0, cLit: warmLit, cDark: warmDark, mote: 5, rays: 0, rain: 0, rough: 0.95, tint: 1, ground: 1, paint: 1, expo: 0.5 }
};
// Christmas dusk: the last low sun, a blue sky closing in, light snow falling.
WEATHER.snow = { sun: 5, sunCol: [1, 0.64, 0.46], hemi: 2.5, fog: 0.0015, fogCol: [hz[0] * 0.8, hz[1] * 0.86, hz[2] * 1.05], dome: 0.4, domeH: hz, domeZ: grey(0.26, 0.33, 0.62),
                 cloud: 0.8, cLit: grey(1.7, 1.2, 1.05), cDark: grey(0.34, 0.4, 0.62), mote: 0, rays: 0.8, rain: 0, rough: 0.5, tint: 0.62, ground: 1, paint: 0, expo: 0.38, snow: 1 };
for (const k in LOOK.presets) if (WEATHER[k]) Object.assign(WEATHER[k], LOOK.presets[k]);     // the route's own take on a weather
for (const k in WEATHER) WEATHER[k].snow ??= 0;
const wx = JSON.parse(JSON.stringify(WEATHER.golden));
let wxTarget = WEATHER.golden;
function setWeather(name, instant) {
  if (!WEATHER[name]) return;
  wxTarget = WEATHER[name];
  if (instant) Object.assign(wx, JSON.parse(JSON.stringify(wxTarget)));
  // re-bake what the road and bike reflect, using the new sky
  const u = dome.material.uniforms, was = [u.uA.value, u.uH.value.clone(), u.uZ.value.clone(), u.uPaint.value];
  u.uA.value = wxTarget.dome; u.uH.value.fromArray(wxTarget.domeH); u.uZ.value.fromArray(wxTarget.domeZ); u.uPaint.value = wxTarget.paint;
  envScene.add(sky, dome);
  const rt = pmrem.fromScene(envScene, 0, 0.1, 20000);
  scene.add(sky, dome);
  envRT.dispose(); envRT = rt; scene.environment = rt.texture;
  u.uA.value = was[0]; u.uH.value.copy(was[1]); u.uZ.value.copy(was[2]); u.uPaint.value = was[3];
  document.querySelectorAll('#wx button').forEach(b => b.classList.toggle('on', b.dataset.w === name));
}
function stepWeather(dt) {
  const k = Math.min(1, dt * (SCENERY !== null ? 0.07 : 1.2));
  for (const key in wx) {
    const a = wx[key], b = wxTarget[key];
    if (Array.isArray(a)) for (let i = 0; i < a.length; i++) a[i] += (b[i] - a[i]) * k;
    else wx[key] += (b - a) * (key === 'dome' ? Math.min(1, dt * (SCENERY !== null ? 0.25 : 4)) : k);      // the cloud lid closes fast, so the sun doesn't linger
  }
  sun.intensity = wx.sun; sun.color.setRGB(wx.sunCol[0], wx.sunCol[1], wx.sunCol[2], THREE.SRGBColorSpace);
  hemi.intensity = wx.hemi;
  scene.fog.density = wx.fog; scene.fog.color.fromArray(wx.fogCol);
  const u = dome.material.uniforms; u.uA.value = wx.dome; u.uH.value.fromArray(wx.domeH); u.uZ.value.fromArray(wx.domeZ); u.uPaint.value = wx.paint;
  dome.position.copy(camera.position);
  uCloud.value = wx.cloud; uMote.value = wx.mote; uLid.value = wx.dome; uSunAmt.value = Math.min(1, wx.sun / 10);
  uCloudLit.value.fromArray(wx.cLit); uCloudDark.value.fromArray(wx.cDark); uCloudHaze.value.fromArray(wx.fogCol);
  terrainMat.color.setScalar(wx.ground);                                          // wet ground is darker
  rainU.uRain.value = wx.rain; rainMesh.visible = wx.rain > 0.01;
  uSnow.value = wx.snow; snowMesh.visible = wx.snow > 0.01;
  road.material.roughness = wx.rough; road.material.color.setScalar(wx.tint);     // wet tarmac: darker and glossier
  renderer.toneMappingExposure = wx.expo;
}
document.querySelectorAll('#wx button').forEach(b => b.addEventListener('click', () => setWeather(b.dataset.w)));
// Starry is still being worked on: it only appears on the local copy, not the hosted site.
const LAB = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || location.protocol === 'file:';
if (!LAB) document.querySelector('#wx [data-w="starry"]')?.remove();
document.querySelectorAll('#wx button').forEach(b => { if (!LOOK.weathers.includes(b.dataset.w) && b.dataset.w !== 'starry') b.remove(); });   // only the route's weathers
if (LOOK.weather !== 'golden') setWeather(LOOK.weather, true);
addEventListener('keydown', e => { const n = ['golden', 'overcast', 'rain', 'mist', LAB && 'starry'][+e.key - 1]; if (n && (LOOK.weathers.includes(n) || n === 'starry')) setWeather(n); });

/* ---------- cockpit ---------- */
const rig = new THREE.Group();
rig.position.set(0, -0.33, -0.5);
camera.add(rig);
const [huC, huG] = canvas2d(128, 224);
const huTex = new THREE.CanvasTexture(huC); huTex.colorSpace = THREE.SRGBColorSpace;
{
  const half = [[.205, -.135, .05], [.21, -.13, -.05], [.21, -.07, -.105], [.205, -.005, -.085], [.19, 0, -.02], [.14, 0, 0], [0, 0, 0]];
  const pts = [...half, ...half.slice(0, -1).reverse().map(p => [-p[0], p[1], p[2]])].map(p => new V3(...p));
  const tape = new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: 0.82 });
  const gloss = new THREE.MeshStandardMaterial({ color: 0x101012, roughness: 0.35, metalness: 0.3 });
  rig.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 140, 0.0135, 12), tape));
  for (const sx of [-1, 1]) {
    const hood = new THREE.Mesh(new THREE.CapsuleGeometry(0.018, 0.075, 6, 14), gloss);
    hood.position.set(sx * 0.207, 0.022, -0.115); hood.rotation.x = -1.0; rig.add(hood);
  }
  const stem = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.03, 0.12), gloss); stem.position.set(0, -0.004, 0.06); rig.add(stem);
  const unit = new THREE.Mesh(new THREE.BoxGeometry(0.054, 0.012, 0.092), gloss); unit.position.set(0, 0.03, -0.075); unit.rotation.x = 0.4; rig.add(unit);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.047, 0.083).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: huTex }));
  screen.position.y = 0.0065; unit.add(screen);
  const tyre = new THREE.Mesh(new THREE.TorusGeometry(0.335, 0.014, 10, 72), tape); tyre.rotation.y = Math.PI / 2; tyre.position.set(0, -0.66, -0.12); rig.add(tyre);
  rig.traverse(o => { if (o.isMesh && o !== screen) o.receiveShadow = true; });
}
function drawHeadUnit(kmh, w) {
  huG.fillStyle = '#d9dccf'; huG.fillRect(0, 0, 128, 224);
  huG.fillStyle = '#16181a'; huG.textAlign = 'center';
  huG.font = '600 58px Helvetica, Arial, sans-serif'; huG.fillText(kmh.toFixed(0), 64, 82);
  huG.font = '600 13px Helvetica, Arial, sans-serif'; huG.fillText('KM/H', 64, 104);
  huG.fillRect(14, 122, 100, 2);
  huG.font = '600 40px Helvetica, Arial, sans-serif'; huG.fillText(w.toFixed(0), 64, 176);
  huG.font = '600 13px Helvetica, Arial, sans-serif'; huG.fillText('WATTS', 64, 198);
  huTex.needsUpdate = true;
}

/* ---------- lens ---------- */
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: 4 }));
composer.setSize(innerWidth, innerHeight);      // size its buffers for the screen's pixel ratio now, as a window resize would, so the first view is as sharp as later ones
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.22, 0.6, 3.5);
composer.addPass(bloom);
const rays = new ShaderPass({      // light shafts: smear the bright sky outward from the sun
  uniforms: { tDiffuse: { value: null }, uSunUv: { value: new THREE.Vector2(0.5, 0.5) }, uAmt: { value: 0 }, uThr: { value: hazeLum * 2.0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform vec2 uSunUv; uniform float uAmt, uThr; varying vec2 vUv;
    void main(){
      vec3 base = texture2D(tDiffuse, vUv).rgb;
      vec2 d = uSunUv - vUv;
      float j = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
      vec3 acc = vec3(0.); float w = 1., tot = 0.;
      for (int i = 0; i < 36; i++) {
        vec2 uv = vUv + d * ((float(i) + j) / 36.) * 0.92;
        float inb = step(0., uv.x) * step(uv.x, 1.) * step(0., uv.y) * step(uv.y, 1.);
        vec3 c = texture2D(tDiffuse, uv).rgb;
        acc += c * smoothstep(uThr, uThr * 2.5, dot(c, vec3(0.3, 0.6, 0.1))) * w * inb;
        tot += w; w *= 0.965;
      }
      gl_FragColor = vec4(base + acc / tot * uAmt, 1.);
    }`
});
composer.addPass(rays);
composer.addPass(new OutputPass());
const lens = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uSpeed: { value: 0 }, uRain: { value: 0 }, uPaint: { value: 0 }, uAspect: { value: innerWidth / innerHeight } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime, uSpeed, uRain, uPaint, uAspect; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    vec3 drops(vec2 uv, float t){            // water on the lens: each drop lands, sits, slides a little and dries
      vec2 off = vec2(0.); float m = 0.;
      for (int L = 0; L < 2; L++) {
        vec2 g = vec2(9. * uAspect, 9.) * (1. + float(L) * 0.7);
        vec2 p = uv * g + float(L) * 17.3, i = floor(p), f = fract(p) - 0.5;
        float h1 = h(i), h2 = h(i + 31.7);
        float life = fract(t * (0.08 + h2 * 0.1) + h1 * 9.);
        float on = step(0.6, h1) * smoothstep(0., 0.04, life) * (1. - smoothstep(0.6, 1., life));
        vec2 d = f - (vec2(h1, h2) - 0.5) * 0.5 + vec2(0., life * 0.14 * h2);
        float R = 0.08 + h2 * 0.1, k = smoothstep(R, R * 0.55, length(d)) * on;
        off -= d * k * 0.9 / g; m += k;
      }
      return vec3(off, m);
    }
    float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
      return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
    vec3 painted(vec2 uv){                   // rebuild the picture from overlapping dabs of paint
      float ang = floor(vn(uv * vec2(uAspect, 1.) * 2.3) * 5.) * 0.63 + 0.3, ca = cos(ang), sa = sin(ang);     // brush direction changes from patch to patch
      vec2 size = vec2(0.015, 0.0052);
      vec2 p = vec2(ca * uv.x * uAspect + sa * uv.y, -sa * uv.x * uAspect + ca * uv.y) / size;
      float row = floor(p.y); p.x += 0.5 * mod(row, 2.);
      vec2 id = floor(p), jit = (vec2(h(id), h(id + 7.3)) - 0.5) * 0.4, f = fract(p) - 0.5 - jit;
      vec2 c = id + 0.5 + jit; c.x -= 0.5 * mod(row, 2.); c *= size;
      vec3 col = texture2D(tDiffuse, vec2((ca * c.x - sa * c.y) / uAspect, sa * c.x + ca * c.y)).rgb * (0.88 + 0.24 * h(id + 3.1));
      col = mix(col, texture2D(tDiffuse, uv).rgb, 0.3);                         // keep some of the true picture so shapes stay readable
      col *= 1. - 0.22 * smoothstep(0.28, 0.55, length(f));                    // each dab is darker at its edge
      float l = dot(col, vec3(0.3, 0.6, 0.1));
      col = mix(vec3(l), col, 1.4);                                             // richer colour
      return mix(col * vec3(0.82, 0.9, 1.25), col * vec3(1.12, 1.04, 0.86), smoothstep(0.1, 0.6, l));   // blue shadows, warm lights
    }
    void main(){
      vec2 c = vUv - 0.5; float r2 = dot(c, c);
      vec2 dir = c * r2 * (0.02 + 0.2 * uSpeed);            // edges streak with speed
      vec3 dr = uRain > 0.01 ? drops(vUv, uTime) * uRain : vec3(0.);
      vec2 uv0 = vUv + dr.xy;
      vec3 col = vec3(0.);
      for (int i = 0; i < 8; i++) col += texture2D(tDiffuse, uv0 - dir * (float(i) / 7.)).rgb;
      col = col / 8. + dr.z * 0.012;
      if (uPaint > 0.01) col = mix(col, painted(uv0), uPaint);
      col *= 1. - smoothstep(0.12, 0.62, r2) * 0.55;        // vignette
      col += (h(vUv * 917. + fract(uTime) * 31.) - 0.5) * 0.035;   // grain
      gl_FragColor = vec4(col, 1.);
    }`
});
composer.addPass(lens);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
  lens.uniforms.uAspect.value = innerWidth / innerHeight;
  uPx.value = innerHeight * Math.min(devicePixelRatio, 2) / (2 * Math.tan(0.6));
});

/* ---------- input: keys, slider, smart trainer ---------- */
const START = route.start || 0;        // where on the road the route begins, in metres
const st = { s: START, v: 6, power: 220, target: 220, dist: 0, time: 0, trainer: false };
window.ride = st; st.haze = hazeCol; st.built = st0;
st.goNear = (x, z) => { let b = 0, bd = 1e12; for (let i = 0; i < N; i++) { const d = (P[i].x - x) ** 2 + (P[i].z - z) ** 2; if (d < bd) { bd = d; b = i; } } st.s = Math.max(0, b * LEN / N - 60); return Math.round(Math.sqrt(bd)); };   // for checking: ride to the road nearest a point
st.weather = (n, i) => setWeather(n, i);
const skip = m => { st.s = (((st.s + m) % LEN) + LEN) % LEN; };
const setTarget = w => { st.target = Math.min(900, Math.max(0, w)); $('pwr').value = st.target; };
addEventListener('keydown', e => {
  if (e.target === $('pwr') && e.key.startsWith('Arrow')) e.preventDefault();     // the arrows mean the same with the slider focused: no extra slider step
  if (e.key === 'ArrowUp') setTarget(st.target + 10);
  if (e.key === 'ArrowDown') setTarget(st.target - 10);
  if (e.key === 'ArrowRight') skip(250);
  if (e.key === 'ArrowLeft') skip(-250);
});
$('pwr').addEventListener('input', e => { st.target = +e.target.value; });

// hide everything on screen, leaving only the ride: the button, the H key, or by voice. H, a click, or "show" brings it back.
const setClean = hide => document.body.classList.toggle('clean', hide);
const isClean = () => document.body.classList.contains('clean');
$('clean').addEventListener('click', e => { e.stopPropagation(); setClean(true); });
addEventListener('click', () => { if (isClean()) setClean(false); });
addEventListener('keydown', e => { if ((e.key === 'h' || e.key === 'H') && !e.metaKey && !e.ctrlKey && !e.altKey) setClean(!isClean()); });
// full screen: the button or the F key; Esc (or F, or the button) leaves. Safari on iPad still needs the webkit names.
const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
function toggleFullscreen() {
  const d = document.documentElement;
  if (fsEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else (d.requestFullscreen || d.webkitRequestFullscreen)?.call(d)?.catch?.(() => {});
}
const fsShow = () => { $('fs').classList.toggle('on', !!fsEl()); $('fs').textContent = fsEl() ? 'Exit full screen' : 'Full screen'; };
if (!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen)) $('fs').hidden = true;   // iPhone: no full screen for pages
$('fs').addEventListener('click', e => { e.stopPropagation(); toggleFullscreen(); });
addEventListener('fullscreenchange', fsShow); addEventListener('webkitfullscreenchange', fsShow);
addEventListener('keydown', e => {
  if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey && !e.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) toggleFullscreen();
});
$('skip').addEventListener('click', () => skip(250));
/* Smart trainer. Power is read from the Cycling Power service. If the trainer also has the Fitness Machine
   Service (FTMS), the game takes control of it and sends the road gradient, so climbs feel harder on the bike.
   Bkool trainers without FTMS (the Smart Pro 3, sold by Zycle as the Smart ZPro) take ANT+ FE-C data pages, bare,
   on a Bkool characteristic instead: the format comes from a recording of Kinomap driving one.
   Without either, or if the trainer refuses control, it stays power only. */
const bike = { dev: null, known: null, point: null, busy: false, sent: 0, at: 0, fails: 0, timer: 0, tries: 0 };
// How much of the road's gradient the trainer is asked to feel. Half by default, like most indoor games,
// so a 10 % climb pedals like 5 %; descents count half again. ?hills=100 gives the full gradient, ?hills=0 none.
const HILLS_KEY = 'golden-hour-ride-hills';         // kept in this browser; ?hills= sets it for one visit
let HILLS = (() => {
  const q = new URLSearchParams(location.search).get('hills');
  let n = 50; try { const k = localStorage.getItem(HILLS_KEY); if (k !== null && isFinite(+k)) n = +k; } catch {}
  if (q !== null && q !== '' && isFinite(+q)) n = +q;
  return Math.max(0, Math.min(100, n)) / 100;
})();
const setHills = (pct, keep = true) => {          // keep: remember it in this browser (not for a one-visit ?hills=)
  HILLS = Math.max(0, Math.min(100, Math.round(pct / 10) * 10)) / 100;
  if (keep) try { localStorage.setItem(HILLS_KEY, String(Math.round(HILLS * 100))); } catch {}
  $('hval').textContent = HILLS ? 'Hills ' + Math.round(HILLS * 100) + ' %' : 'Hills off';
  bike.at = 0;                                      // tell the trainer straight away
};
const TRAINER_KEY = 'golden-hour-ride-trainer';     // the last trainer used: { id, name }, kept in this browser
const lastTrainer = () => { try { return JSON.parse(localStorage.getItem(TRAINER_KEY)) || null; } catch { return null; } };
const btLabel = () => {
  const last = lastTrainer();
  $('bt').textContent = bike.dev ? (bike.point ? 'Trainer: power and gradient' : 'Trainer: power only')
    : bike.known || (last && navigator.bluetooth && navigator.bluetooth.getDevices) ? 'Reconnect trainer' : 'Connect trainer';
};
$('hless').addEventListener('click', () => setHills(HILLS * 100 - 10));
$('hmore').addEventListener('click', () => setHills(HILLS * 100 + 10));

// write one command to the control point and wait for the trainer's reply to it
const ftmsAsk = (point, bytes) => new Promise((ok, no) => {
  const end = () => { clearTimeout(t); point.removeEventListener('characteristicvaluechanged', reply); };
  const reply = e => {
    const yes = ftmsReply(e.target.value, bytes[0]);
    if (yes === null) return;
    end(); yes ? ok() : no(new Error('trainer refused'));
  };
  const t = setTimeout(() => { end(); no(new Error('no reply from trainer')); }, 3000);
  point.addEventListener('characteristicvaluechanged', reply);
  point.writeValueWithResponse(Uint8Array.from(bytes)).catch(err => { end(); no(err); });
});

// about once a second, or sooner when the gradient has moved by more than 0.5 %
// In a workout step with a power target (and ERG on), the trainer is asked to hold that power instead.
// The Bkool does not hold a power when asked to (FE-C page 49 made it lighter, not heavier), but it does follow the
// gradient. So hold the power through the gradient: power = K × slope (%) × the trainer's speed (m/s).
// K is not mass × g / 100 (7 W for our 71.6 kg) as physics says: a ride logged with ?ergdebug showed the Bkool gives about a
// third of that, K ≈ 2.55, the same at every power. With the physics value the ride asked for a third of the slope a new
// target needed and left a slow correction to find the rest, so each step up took 20-30 s. Now K is measured as you ride,
// from the power you make at a slope that has been steady for a few seconds, and kept in this browser for the next ride,
// so a new target gets the right slope at once and the trainer is there within a second or two.
const ERGK_KEY = 'golden-hour-ride-bkool-k';
bike.ergK = (() => { try { const k = +localStorage.getItem(ERGK_KEY); if (k >= 0.5 && k <= 10) return k; } catch {} return 2.5; })();
function ergGrade(target) {
  const now = performance.now(), dt = Math.min(2, (now - (bike.ergAt || now)) / 1000); bike.ergAt = now;
  const v = bike.speed || 0, fresh = now - (bike.speedAt || 0) < 3000;
  // learn K, only from a steady moment: the slope unchanged for 10 s, pedalling. The Bkool takes up to 10 s to climb to a
  // higher resistance (it drops in 2), so measuring sooner caught the power still rising and pulled K down after each step up.
  if (Math.abs(bike.sent - (bike.steadyVal ?? -99)) > 0.2) { bike.steadyVal = bike.sent; bike.steadyAt = now; }
  if (fresh && v > 3 && bike.sent > 1 && st.power > 30 && now - bike.steadyAt > 10000) {
    const est = wo.avg / (bike.sent * v);
    if (est >= 0.5 && est <= 10) bike.ergK += (est - bike.ergK) * Math.min(1, dt / 20);
    if (now - (bike.ergSaved || 0) > 10000) { bike.ergSaved = now; try { localStorage.setItem(ERGK_KEY, bike.ergK.toFixed(3)); } catch {} }
  }
  return Math.max(0, Math.min(20, target / (bike.ergK * Math.max(3, v))));
}
async function sendGrade() {
  const now = performance.now(), wait = now - bike.at, watts = workoutWatts(), road = workoutGrade() ?? grade;
  let mode = watts === null ? 'sim' : 'erg', val;
  if (mode === 'erg' && bike.kind === 'bkool') {                                     // a power target, held through the gradient
    mode = 'erg-slope';
    val = ergGrade(watts);
  } else val = mode === 'erg' ? watts : Math.max(-20, Math.min(20, road)) * (road > 0 ? HILLS : HILLS * 0.5);
  if (!bike.point || bike.busy || wait < 250) return;
  if (mode === bike.mode && wait < 1000 && Math.abs(val - bike.sent) <= (mode === 'erg' ? 1 : mode === 'erg-slope' ? 0.15 : 0.5)) return;
  bike.busy = true; bike.at = now;
  const point = bike.point;
  try {
    if (bike.kind === 'bkool') await point.writeValueWithoutResponse(bkoolGrade(val));
    else await point.writeValueWithResponse(mode === 'erg' ? ftmsTargetPower(val) : simParams(val));
    bike.sent = val; bike.mode = mode; bike.fails = 0; bike.sentAt = performance.now();
  }
  catch (err) {
    // three misses in a row: give up on gradient and carry on with power only
    if (bike.point === point && ++bike.fails >= 3) { bike.point = null; clearInterval(bike.timer); btLabel(); }
  }
  bike.busy = false;
}

// take control of the trainer's resistance: FTMS if it has it, otherwise Bkool's own channel, otherwise power only
async function ftmsStart(server) {
  clearInterval(bike.timer);
  let point = null, kind = null;
  try {
    point = await (await server.getPrimaryService(FTMS)).getCharacteristic(FTMS_POINT);
    await point.startNotifications();
    await ftmsAsk(point, [OP_CONTROL]);
    kind = 'ftms';
  } catch (err) {}
  if (!kind) try {
    point = await (await server.getPrimaryService(BKOOL)).getCharacteristic(BKOOL_CMD);
    await point.writeValueWithoutResponse(bkoolWeights(RIDER_KG, BIKE_KG));           // page 55: rider and bike weight
    await point.writeValueWithoutResponse(BKOOL_NO_WIND);                            // page 50: no wind
    kind = 'bkool';
    try {                                                   // Bkool's own data, every 2 s: power, speed, and cadence in byte 4 (rpm)
      const data = await (await server.getPrimaryService(BKOOL)).getCharacteristic(BKOOL_DATA);
      await data.startNotifications();
      data.addEventListener('characteristicvaluechanged', e => {
        const b = bkoolData(e.target.value); if (!b) return;
        setCadence(b.cadence);
        bike.speed = b.speed; bike.speedAt = performance.now();
      });
    } catch (err) {}                                        // no cadence, but the trainer still works
  } catch (err) {}
  if (!kind) { bike.point = null; return; }                // no way to control it: power only
  Object.assign(bike, { point, kind, busy: false, sent: 0, at: 0, fails: 0 });
  bike.timer = setInterval(sendGrade, 250);
}

// give up on a slow Bluetooth step instead of hanging on it
const within = (p, ms) => new Promise((ok, no) => { const t = setTimeout(() => no(new Error('timed out')), ms); p.then(v => { clearTimeout(t); ok(v); }, e => { clearTimeout(t); no(e); }); });
const watched = new WeakSet();

// Power comes from the Cycling Power service; a trainer that only has FTMS reports it in Indoor Bike Data instead.
// Cadence, when the trainer or power meter reports it: FTMS gives rpm directly, Cycling Power gives a crank
// revolution count and the time of the last one, so cadence comes from the change between messages.
const setCadence = rpm => { st.cad = Math.round(Math.max(0, Math.min(250, rpm))); st.cadAt = performance.now(); };
function cadenceNow() { return st.cad == null ? null : performance.now() - st.cadAt > 5000 ? 0 : st.cad; }   // nothing new for 5 s: stopped
const crank = { revs: null, time: 0, at: 0 };
const onCps = d => { const c = cpsCadence(d, crank, performance.now()); if (c && c.rpm != null) setCadence(c.rpm); else if (c && c.stopped && st.cad) setCadence(0); };
const onFtmsCadence = d => { const rpm = ftmsCadence(d); if (rpm !== null) setCadence(rpm); };
async function readPower(server) {
  let ch = null;
  try { ch = await (await server.getPrimaryService('cycling_power')).getCharacteristic('cycling_power_measurement'); } catch {}
  if (ch) {
    await ch.startNotifications();
    ch.addEventListener('characteristicvaluechanged', e => { st.trainer = true; setTarget(cpsPower(e.target.value)); onCps(e.target.value); });
    return;
  }
  ch = await (await server.getPrimaryService(FTMS)).getCharacteristic(FTMS_BIKE);
  await ch.startNotifications();
  ch.addEventListener('characteristicvaluechanged', e => { const w = ftmsPower(e.target.value); onFtmsCadence(e.target.value); if (w !== null) { st.trainer = true; setTarget(w); } });
}

// connect to one trainer and start reading its power (and sending gradient, if it allows)
async function useTrainer(dev) {
  let server;
  try { server = await within(dev.gatt.connect(), 8000); await readPower(server); }
  catch (err) { try { dev.gatt.disconnect(); } catch {} throw err; }      // don't leave a half-set-up trainer connected
  if (!watched.has(dev)) {
    watched.add(dev);
    dev.addEventListener('gattserverdisconnected', () => {
      const wasInUse = bike.dev === dev;            // not a trainer we dropped ourselves because it failed to set up
      st.trainer = false; clearInterval(bike.timer); bike.dev = bike.point = null; btLabel();
      if (wasInUse) rejoin(dev);
    });
  }
  bike.dev = bike.known = dev; bike.tries = 0; $('bt').title = dev.name || '';
  try { localStorage.setItem(TRAINER_KEY, JSON.stringify({ id: dev.id, name: dev.name || '' })); } catch {}
  await ftmsStart(server);
  if (dev.gatt.connected) btLabel();
}

// the trainer dropped out (out of range, asleep, a blip): try it again a few times before giving up
async function rejoin(dev) {
  while (!bike.dev && bike.known === dev && bike.tries < 6) {
    bike.tries++; $('bt').textContent = 'Reconnecting…';
    await new Promise(r => setTimeout(r, 2500));
    if (bike.dev || bike.known !== dev) return;
    try { await useTrainer(dev); return; } catch (err) { clearInterval(bike.timer); bike.dev = bike.point = null; }
  }
  btLabel();
}

// trainers this browser already has permission for, the one used last first
async function knownTrainers() {
  const list = bike.known ? [bike.known] : [], last = lastTrainer();
  if (navigator.bluetooth.getDevices) {
    try { for (const d of await navigator.bluetooth.getDevices()) if (!list.includes(d)) (last && d.id === last.id ? list.unshift(d) : list.push(d)); } catch {}
  }
  return list;
}

$('bt').addEventListener('click', async () => {
  if (!navigator.bluetooth) { $('bt').textContent = 'Needs Chrome or Edge'; return; }
  if (bike.busyJoin) return;
  bike.busyJoin = true; bike.tries = 99;                    // a click takes over from any automatic retry
  try {
    if (!bike.dev) {
      for (const dev of await knownTrainers()) {
        $('bt').textContent = 'Reconnecting…';
        try { await useTrainer(dev); return; } catch (err) { clearInterval(bike.timer); bike.dev = bike.point = null; }
      }
    }
    // nothing remembered, or it did not answer: show the browser's list of trainers nearby
    btLabel();
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: ['cycling_power'] }, { services: [FTMS] }], optionalServices: ['cycling_power', FTMS, BKOOL] });
    $('bt').textContent = 'Connecting…';
    if (bike.dev && bike.dev !== dev) { const old = bike.dev; bike.known = dev; try { old.gatt.disconnect(); } catch {} }
    await useTrainer(dev);
  } catch (err) { if (!bike.dev) { clearInterval(bike.timer); bike.point = null; } btLabel(); }
  finally { bike.busyJoin = false; }
});
btLabel();
setHills(HILLS * 100, false);

/* ---------- heart-rate monitor: the standard Bluetooth Heart Rate service, any chest strap or armband ---------- */
const HR_KEY = 'golden-hour-ride-hrm';                // the last monitor used: { id, name }, kept in this browser
const hrm = { dev: null, bpm: null, at: 0, busy: false, tries: 0 };
function hrNow() { return hrm.bpm == null || performance.now() - hrm.at > 5000 ? null : hrm.bpm; }   // nothing for 5 s: no reading
function showHr(el, hr) {                              // the number, and a heart that beats at that rate (faded with no reading)
  el.textContent = hr === null ? '–' : hr;
  el.classList.toggle('live', hr !== null);
  if (hr !== null) el.style.setProperty('--beat', (60 / hr).toFixed(2) + 's');
}
const hrLabel = t => { $('hrbtn').textContent = t || (hrm.dev ? 'Heart rate: on' : 'Heart rate'); $('hrbtn').classList.toggle('on', !!hrm.dev); };
function hrParse(d) { const bpm = hrBpm(d); if (bpm !== null) { hrm.bpm = bpm; hrm.at = performance.now(); } }
async function useHrm(dev) {
  let server;
  try {
    server = await within(dev.gatt.connect(), 8000);
    const ch = await (await server.getPrimaryService('heart_rate')).getCharacteristic('heart_rate_measurement');
    await ch.startNotifications();
    ch.addEventListener('characteristicvaluechanged', e => hrParse(e.target.value));
  } catch (err) { try { dev.gatt.disconnect(); } catch {} throw err; }
  if (!dev._hrWatched) {
    dev._hrWatched = true;
    dev.addEventListener('gattserverdisconnected', async () => {     // dropped out: try again a few times
      const was = hrm.dev === dev; hrm.dev = null; hrLabel();
      if (!was) return;
      for (hrm.tries = 0; hrm.tries < 5 && !hrm.dev; hrm.tries++) {
        hrLabel('Heart rate: reconnecting…');
        await new Promise(r => setTimeout(r, 3000));
        try { await useHrm(dev); } catch (err) {}
      }
      hrLabel();
    });
  }
  hrm.dev = dev; hrm.tries = 99;
  try { localStorage.setItem(HR_KEY, JSON.stringify({ id: dev.id, name: dev.name || '' })); } catch {}
  $('hrbtn').title = dev.name || ''; hrLabel();
}
$('hrbtn').addEventListener('click', async () => {
  if (!navigator.bluetooth) { hrLabel('Needs Chrome or Edge'); return; }
  if (hrm.busy) return;
  if (hrm.dev) { const d = hrm.dev; hrm.dev = null; hrm.tries = 99; try { d.gatt.disconnect(); } catch {} hrm.bpm = null; hrLabel(); return; }   // a second click disconnects
  hrm.busy = true;
  try {
    let last = null; try { last = JSON.parse(localStorage.getItem(HR_KEY)); } catch {}
    if (last && navigator.bluetooth.getDevices) {    // the remembered monitor, without the browser's list
      for (const d of await navigator.bluetooth.getDevices().catch(() => [])) {
        if (d.id !== last.id) continue;
        hrLabel('Heart rate: connecting…');
        try { await useHrm(d); return; } catch (err) {}
      }
    }
    hrLabel();
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
    hrLabel('Heart rate: connecting…');
    await useHrm(dev);
  } catch (err) { hrLabel(); }
  finally { hrm.busy = false; }
});

/* ---------- ride log: distance ridden, kept in this browser (localStorage) ---------- */
{
  const KEY = 'golden-hour-ride-log', MIN = 100;         // rides under 100 m are not kept
  const load = () => { try { const a = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(a) ? a : []; } catch { return []; } };
  const ride = { t: new Date().toISOString(), c: ROUTE_ID, n: route.short || route.name || ROUTE_ID, m: 0, s: 0 };
  let last = performance.now(), ok = true;
  const save = () => {
    const now = performance.now();
    if (!document.hidden) ride.s += Math.min(10, (now - last) / 1000);
    last = now; ride.m = Math.round(st.dist);
    if (ride.m < MIN) return;
    const all = load().filter(r => r.t !== ride.t); all.push({ ...ride, s: Math.round(ride.s) });
    try { localStorage.setItem(KEY, JSON.stringify(all.slice(-300))); ok = true; } catch { ok = false; }
  };
  const km = m => (m / 1000).toFixed(m < 99950 ? 1 : 0), box = $('log'), btn = $('logbtn');
  const day = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const mins = s => s < 3600 ? Math.round(s / 60) + ' min' : Math.floor(s / 3600) + ' h ' + Math.round(s % 3600 / 60) + ' min';
  const draw = () => {
    const all = load().filter(r => r.t !== ride.t); if (st.dist >= MIN) all.push({ ...ride, m: Math.round(st.dist) });
    const today = new Date().toDateString(), sum = f => all.filter(f).reduce((a, r) => a + r.m, 0);
    const rows = all.slice(-10).reverse().map(r => `<tr><td>${day(r.t)}</td><td class="muted">${r.n || (r.c === 'leckhampton' ? 'Leckhampton' : 'Alps')}</td><td class="muted">${mins(r.s)}</td><td>${km(r.m)} km</td></tr>`).join('');
    box.innerHTML = `<h3>Ride log</h3><div class="tot"><div><b>${km(sum(r => new Date(r.t).toDateString() === today))}</b><span>km today</span></div>` +
      `<div><b>${km(sum(() => true))}</b><span>km in total</span></div><div><b>${all.length}</b><span>rides</span></div></div>` +
      (rows ? `<table>${rows}</table>` : `<div class="muted">Rides appear here after the first 100 m.</div>`) +
      (ok ? '' : `<div class="muted" style="margin-top:8px">This browser is not letting the page save, so the log will not be kept.</div>`) +
      (all.length ? `<button id="logclear">Clear log</button>` : '');
    const c = $('logclear'); if (c) c.onclick = () => { if (confirm('Delete the whole ride log from this browser?')) { try { localStorage.removeItem(KEY); } catch {} st.dist = 0; ride.s = 0; draw(); } };
  };
  btn.onclick = () => {
    box.hidden = !box.hidden; btn.classList.toggle('on', !box.hidden); if (!box.hidden) draw();
    if (!box.hidden) { $('wo').hidden = true; $('wobtn').classList.remove('on'); }        // one panel at a time
  };
  setInterval(() => { save(); if (!box.hidden) draw(); }, 5000);
  addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', save);
}

/* ---------- workouts: power targets step by step, read from MyWhoosh workout files ----------
   Each step holds a power (a fraction of FTP), ramps between two, sets a gradient, or is free riding.
   With ERG on and a trainer under control, the trainer holds the target power; otherwise it follows the road. */
const WO_KEY = 'golden-hour-ride-workouts', FTP_KEY = 'golden-hour-ride-ftp', ERG_KEY = 'golden-hour-ride-erg';
const HRMAX_KEY = 'golden-hour-ride-hrmax';
const wo = { builtIn: [], hrmax: +keep.get(HRMAX_KEY, 168) || 168, list: keep.get(WO_KEY, []), ftp: +keep.get(FTP_KEY, 200) || 200, erg: keep.get(ERG_KEY, true) !== false, run: null, avg: 0, msg: '', doneAt: 0 };

/* Coach: a workout can have a spoken coach, in workouts/<name>/coach.json: lines timed within each step that explain it and
   keep you going, and short remarks for when you ride too hard, too easy, or off the cadence. The clips are spoken ahead of
   time by tools/build_coach_audio.py (pocket-tts) into workouts/<name>/audio/; a line without a clip is read by the browser. */
const COACH_KEY = 'golden-hour-ride-coach', LANGS = { english: 'en-GB', german: 'de-DE', spanish: 'es-ES', french: 'fr-FR', italian: 'it-IT', portuguese: 'pt-PT', dutch: 'nl-NL' };
async function loadCoach(dir) {                           // dir: the workout's folder, ending in /
  try {
    const c = await (await fetch(dir + 'coach.json', { cache: 'no-cache' })).json();
    const man = await fetch(dir + 'audio/manifest.json', { cache: 'no-cache' }).then(r => r.json()).catch(() => ({ clips: {} }));
    c.rules = Object.assign({ after_seconds_off: 8, min_gap: 30, quiet_after_step_start: 15, cadence_tolerance: 8, praise_after: 120 }, c.rules);
    c.byStep = []; for (const s of c.steps || []) c.byStep[s.step - 1] = s.cues || [];
    c.clips = man.clips || {}; c.dir = dir + 'audio/'; c.lang = LANGS[c.language] || 'en-GB';
    if (man.numbers) {                                    // spoken numbers for the check-ins, shared by every workout with this voice
      const ndir = `workouts/_shared/${encodeURIComponent(man.numbers)}/`;
      c.nums = await fetch(ndir + 'manifest.json', { cache: 'no-cache' }).then(r => r.json()).then(m => ({ dir: ndir, clips: m.clips || {} })).catch(() => null);
    }
    return c;
  } catch (err) { return null; }                         // no coach for this workout
}
const coach = { on: keep.get(COACH_KEY, true) !== false, busy: false, last: -1e9, queue: [], el: null, duck: 1 };
function coachStop() {
  coach.queue.length = 0; coach.busy = false; coach.duck = 1; coachFig.line(null);
  if (coach.el) { coach.el.onended = coach.el.onerror = null; coach.el.pause(); coach.el = null; }
  try { speechSynthesis.cancel(); } catch {}
}
function coachSay(c, line, important) {                   // timed lines wait their turn; remarks are dropped if the coach is busy
  if (!coach.on || !c || !line) return;
  if (!important && (coach.busy || coach.queue.length)) return;
  coach.queue.push([c, line]);
  if (!coach.busy) coachNext();
}
function coachNext() {
  const item = coach.queue.shift();
  if (!item) { coach.busy = false; coach.duck = 1; coachFig.line(null); return; }
  const [c, line] = item;
  coachFig.line(line);                                    // caption, and a fist pump for a lively line
  coach.busy = true; coach.duck = 0.35;                   // the wind and tyres go quiet while the coach speaks
  let over = false;
  const done = () => { if (over) return; over = true; coach.el = null; coach.last = performance.now() / 1000; coachNext(); };
  const speak = () => {
    if (!window.speechSynthesis) return done();
    const u = new SpeechSynthesisUtterance(line.text); u.lang = c.lang; u.onend = u.onerror = done; speechSynthesis.speak(u);
  };
  // a line is one clip, or (a check-in) several played back to back: phrase, number, unit, verdict
  const urls = (line.parts || [{ id: line.id }]).map(p => {
    if (p.n != null) { const k = c.nums && c.nums.clips['n' + p.n]; return k ? c.nums.dir + k.file : null; }
    const k = c.clips[p.id]; return k ? c.dir + k.file : null;
  });
  if (urls.some(u => !u)) return speak();                 // anything missing: the browser reads the whole line instead
  let i = 0, fellBack = false;
  const fallback = () => { if (!over && !fellBack) { fellBack = true; speak(); } };
  const playNext = () => {
    if (over || fellBack) return;
    if (i >= urls.length) return done();
    const a = new Audio(urls[i++]); coach.el = a; coachFig.listen(a);
    a.onended = playNext; a.onerror = fallback;
    a.play().catch(() => { if (coach.el === a) fallback(); });
  };
  playNext();
}
// Check-ins: every few minutes, the coach reads out your heart rate, or your power and cadence, and says how it looks.
const numClip = n => n <= 220 ? Math.round(n) : Math.round(n / 5) * 5;            // the spoken numbers: exact to 220, then in fives
function hrCeiling(f) { return f == null ? 0.85 : f < 0.55 ? 0.70 : f < 0.75 ? 0.80 : f < 0.90 ? 0.88 : f < 1.05 ? 0.93 : 1.0; }   // share of max HR to expect
function checkinLine(c, kind, r) {
  const K = c.checkins, U = K.units || {}, P = K[kind] || {}, intro = pick(P.intro, r.lastChk), parts = [], words = [];
  if (!intro) return null;
  const add = (part, text) => { parts.push(part); words.push(text); };
  add({ id: intro.id }, intro.text);
  let verdict;
  if (kind === 'heart_rate') {
    const hr = Math.round(hrNow()), share = hr / wo.hrmax, top = hrCeiling(fracNow());
    add({ n: numClip(hr) }, String(hr)); add({ id: 'unit-bpm' }, U.bpm || 'beats per minute.');
    verdict = pick(P[share <= top ? 'good' : share <= top + 0.04 ? 'high' : 'too_high']);
  } else {
    const w = Math.round(wo.avg), cad = cadenceNow(), tgt = targetNow(), tol = tgt === null ? 0 : Math.max(10, tgt * 0.05);
    add({ n: numClip(w) }, String(numClip(w)));
    if (cad) { add({ id: 'unit-watts_and' }, U.watts_and || 'watts, and'); add({ n: numClip(cad) }, String(cad)); add({ id: 'unit-rpm' }, U.rpm || 'r p m.'); }
    else add({ id: 'unit-watts' }, U.watts || 'watts.');
    verdict = pick(P[tgt === null || Math.abs(w - tgt) <= tol ? 'good' : w > tgt ? 'high' : 'low'] || P.good);
  }
  if (verdict) add({ id: verdict.id }, verdict.text);
  r.lastChk = intro.id;
  return { id: 'checkin', parts, text: words.join(' ') };
}
function checkinTick(c, r, s, dt) {
  const K = c.checkins;
  if (!K || r.paused) return;
  r.chkClock = (r.chkClock || 0) + dt;
  if (r.chkClock < (r.nextChk ?? K.first_after ?? 150)) return;
  const now = performance.now() / 1000, soon = (c.byStep[r.i] || []).some(l => {   // never just before one of the step's own lines
    const at = l.at != null ? l.at : s.dur - (l.before_end || 0); return !r.said.has(l.id) && at - r.st < 25;
  });
  if (coach.busy || coach.queue.length || now - coach.last < 10 || r.st < c.rules.quiet_after_step_start || s.dur - r.st < 25 || soon) return;   // wait for a quiet moment
  const hrTurn = r.chkTurn % 2 === 0 && hrNow() !== null && K.heart_rate;
  const kind = hrTurn ? 'heart_rate' : st.power >= 10 && K.power ? 'power' : null;
  r.chkTurn++; r.nextChk = r.chkClock + (K.every || 240);
  if (kind) coachSay(c, checkinLine(c, kind, r), false);
}
const pick = (pool, last) => { const p = (pool || []).filter(l => l.id !== last); return p.length ? p[Math.floor(Math.random() * p.length)] : (pool || [])[0]; };
function coachTick(dt) {
  const r = wo.run, c = r && r.w.coach;
  if (!c || !coach.on) return;
  const s = r.w.steps[r.i], R = c.rules;
  for (const line of c.byStep[r.i] || []) {                // the step's own lines, each once, when their moment comes
    if (r.said.has(line.id)) continue;
    const at = line.at != null ? line.at : s.dur - (line.before_end || 0);
    if (r.st >= at) { r.said.add(line.id); if (r.st < at + 20) coachSay(c, line, true); }   // skipped far past it: let it go
  }
  // remarks: only after being off for a while, not right after a step starts, and not too often
  let kind = null;
  const tgt = targetNow(), cad = cadenceNow();
  if (tgt !== null && !r.paused) { const d = wo.avg - tgt, tol = Math.max(10, tgt * 0.05); kind = d > tol ? 'power_high' : d < -tol ? 'power_low' : null; }
  if (!kind && s.rpm && cad) kind = cad > s.rpm + R.cadence_tolerance ? 'cadence_high' : cad < s.rpm - R.cadence_tolerance ? 'cadence_low' : null;
  r.offFor = kind && kind === r.offKind ? r.offFor + dt : 0; r.offKind = kind;
  r.onFor = !kind && tgt !== null && !r.paused ? r.onFor + dt : 0;
  const now = performance.now() / 1000, calm = r.st >= R.quiet_after_step_start && now - coach.last >= R.min_gap;
  if (kind && r.offFor >= R.after_seconds_off && calm) { const l = pick(c.feedback?.[kind], r.lastRemark); r.lastRemark = l?.id; coachSay(c, l, false); r.offFor = 0; }
  else if (r.onFor >= R.praise_after && calm && r.praised !== r.i && s.from >= 0.75) {        // praise: once a step, and only in the efforts
    const l = pick(c.feedback?.on_target, r.lastRemark); r.lastRemark = l?.id; coachSay(c, l, false); r.onFor = 0; r.praised = r.i;
  }
  checkinTick(c, r, s, dt);
}

// The workouts that come with the ride: one folder each in workouts/, holding workout.json (a MyWhoosh file) and, if it has a
// coach, coach.json and audio/. Add or remove a workout by adding or removing its folder; folders starting with _ are not
// workouts (listFolders explains where the list comes from).
const builtInWorkoutNames = () => listFolders('workouts/');
async function loadBuiltInWorkouts() {
  try {
    const names = await builtInWorkoutNames();
    const got = await Promise.all(names.map(n => {
      const dir = `workouts/${encodeURIComponent(n)}/`;
      return fetch(dir + 'workout.json', { cache: 'no-cache' }).then(r => r.json())
        .then(async j => Object.assign(fromMyWhoosh(j), { builtIn: true, coach: await loadCoach(dir) })).catch(() => null);
    }));
    wo.builtIn = got.filter(Boolean);
  } catch (err) { wo.builtIn = []; }                     // the folder is missing: only your own workouts
  if (!$('wo').hidden) drawWoPanel();
}
loadBuiltInWorkouts();
const stepNow = () => wo.run && wo.run.w.steps[wo.run.i];
const fracNow = () => wo.run ? fracAt(stepNow(), wo.run.st) : null;
const targetNow = () => { const f = fracNow(); return f === null ? null : Math.round(f * wo.ftp); };
function workoutWatts() { return wo.erg ? targetNow() : null; }                       // what the trainer should hold, if anything
function workoutGrade() { const s = stepNow(); return s && s.grade != null ? s.grade : null; }
// ?ergdebug: a readout of what the ride asks the trainer for, once a second, and a log of it to save as CSV,
// to see where the power lags behind a new target (the ride, the Bluetooth link, or the trainer).
if (new URLSearchParams(location.search).has('ergdebug')) {
  const box = document.createElement('div'), log = [];
  box.style.cssText = 'position:fixed;left:10px;top:10px;z-index:99;padding:8px 10px;background:rgba(0,0,0,.72);color:#fff;font:12px/1.45 ui-monospace,Menlo,monospace;white-space:pre;border-radius:8px';
  const save = document.createElement('button'); save.textContent = 'Save log'; save.style.cssText = 'margin-top:6px;font:inherit';
  const text = document.createElement('div'); box.append(text, save); document.body.append(box);
  const head = 'time_s,step,step_target_w,trainer_target_w,mode,sent,sent_age_ms,speed_kmh,speed_age_ms,power_w,avg3s_w,ergK,cadence';
  save.onclick = e => {
    e.stopPropagation();
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([head + '\n' + log.join('\n')], { type: 'text/csv' }));
    a.download = 'erg-log.csv'; a.click();
  };
  const t0 = performance.now(), f = (v, d = 0) => v == null || !isFinite(v) ? '' : (+v).toFixed(d);
  setInterval(() => {
    const now = performance.now(), r = wo.run;
    const row = { t: f((now - t0) / 1000, 1), step: r ? r.i + 1 : '', tgt: targetNow(), ask: workoutWatts(), mode: bike.mode || '',
      sent: f(bike.sent, 2), sentAge: bike.sentAt ? f(now - bike.sentAt) : '', kmh: f((bike.speed || 0) * 3.6, 1),
      speedAge: bike.speedAt ? f(now - bike.speedAt) : '', pw: f(st.power), avg: f(wo.avg), ergK: f(bike.ergK, 2), cad: f(cadenceNow()) };
    log.push(Object.values(row).map(v => v ?? '').join(',')); if (log.length > 7200) log.shift();
    text.textContent = `step ${row.step || '-'}  target ${row.tgt ?? '-'} W  asked ${row.ask ?? '-'} W
mode ${row.mode || '-'}  sent ${row.sent}${bike.kind === 'bkool' ? ' %' : ''}  ${row.sentAge} ms ago
trainer ${row.kmh} km/h  (${row.speedAge} ms ago)
power ${row.pw} W  3 s ${row.avg} W  cadence ${row.cad || '-'}
Bkool K ${row.ergK}  ·  ${log.length} s logged`;
  }, 1000);
}
const stepWatts = s => stepWattsAt(s, wo.ftp);

function startWorkout(w) {
  coachStop();
  wo.run = { w, i: 0, st: 0, done: 0, said: new Set(), offFor: 0, onFor: 0, chkClock: 0, chkTurn: 0 }; wo.doneAt = 0;
  $('wo').hidden = true; $('wobtn').classList.add('on'); $('wohud').hidden = false;
  bike.at = 0; drawWorkout();
}
function endWorkout(finished) {
  const c = wo.run && wo.run.w.coach;
  if (finished && c) coachSay(c, c.finish, true); else coachStop();
  wo.run = null; bike.at = 0; $('h-pw').style.color = '';
  $('wobtn').classList.remove('on');
  if (finished) { wo.doneAt = performance.now(); $('wo-name').textContent = 'Workout complete'; $('wo-next').textContent = 'Well ridden.'; }
  else $('wohud').hidden = true;
}
function nextStep() {
  const r = wo.run; r.done += r.w.steps[r.i].dur; r.st = 0; r.i++; bike.at = 0;
  if (r.i >= r.w.steps.length) endWorkout(true);
}
function stepWorkout(dt) {
  wo.avg += (st.power - wo.avg) * Math.min(1, dt / 3);                                   // about a 3-second average
  if (wo.doneAt && performance.now() - wo.doneAt > 8000) { wo.doneAt = 0; if (!wo.run) $('wohud').hidden = true; }
  const r = wo.run;
  if (!r) return;
  r.paused = st.power < 10;                                                               // the clock waits while you are not pedalling
  if (r.paused) return;
  r.st += dt;
  while (wo.run && r.st >= r.w.steps[r.i].dur) { const over = r.st - r.w.steps[r.i].dur; nextStep(); if (wo.run) r.st = over; }
  coachTick(dt);
}
function drawWorkout() {
  const r = wo.run;
  if (!r) return;
  const s = stepNow(), tgt = targetNow(), all = total(r.w), next = r.w.steps[r.i + 1];
  const ok = tgt === null ? null : onTarget(wo.avg, tgt);
  const col = ok === null ? '' : ok ? '#5fe08a' : '#ff5a4e';
  $('h-pw').style.color = col; $('wo-pw').style.color = col;
  $('wo-name').textContent = r.w.name + ' · step ' + (r.i + 1) + ' of ' + r.w.steps.length;
  $('wo-left').textContent = (r.paused ? 'Paused: start pedalling · ' : '') + mmss(r.done + r.st) + ' / ' + mmss(all);
  $('wo-tgt').textContent = tgt === null ? (s.grade != null ? s.grade + ' %' : '–') : tgt;
  $('wo-pw').textContent = Math.round(wo.avg);
  $('wo-step').textContent = mmss(s.dur - r.st); $('wo-steplbl').textContent = stepName(s) + ' · ' + mmss(s.dur);   // time left in the step, and its length
  const cad = cadenceNow();                                                                 // your cadence, if anything reports it
  $('wo-rpm').textContent = cad === null ? '–' : cad;
  const hr = hrNow(); $('wo-hrbox').hidden = !hrm.dev && hr === null; showHr($('wo-hr'), hr);
  $('wo-rpmlbl').textContent = s.rpm ? 'rpm · target ' + s.rpm : 'rpm';
  $('wo-rpm').style.color = cad === null || !s.rpm ? '' : Math.abs(cad - s.rpm) <= 5 ? '#5fe08a' : '#ff5a4e';
  const how = tgt === null ? '' : !wo.erg ? ' · ERG off' : bike.point ? ' · trainer holds it' : bike.dev ? ' · trainer: power only' : '';
  $('wo-next').textContent = (next ? 'Next: ' + stepWatts(next) + ' for ' + mmss(next.dur) : 'Last step') + how;
  drawProfile();
}
function drawProfile() {
  const c = $('wo-prof'), r = wo.run, dpr = Math.min(devicePixelRatio, 2), W = c.clientWidth, H = c.clientHeight;
  if (!W) return;
  if (c.width !== Math.round(W * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  const g = c.getContext('2d'), steps = r.w.steps, all = total(r.w);
  const top = Math.max(1.25, ...steps.map(s => Math.max(s.from || 0, s.to || 0))) * 1.05, y = v => H - Math.max(0.05, v / top) * H;
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  let x = 0;
  steps.forEach((s, i) => {
    const w = s.dur / all * W, a = s.from ?? 0.3, b = s.to ?? 0.3;
    g.globalAlpha = i < r.i ? 0.4 : 0.95;
    g.fillStyle = s.from == null ? 'rgba(255,255,255,.3)' : ZONES[zoneOf((a + b) / 2)][1];
    g.beginPath(); g.moveTo(x + 0.6, H); g.lineTo(x + 0.6, y(a)); g.lineTo(x + w - 0.6, y(b)); g.lineTo(x + w - 0.6, H); g.fill();
    x += w;
  });
  g.globalAlpha = 1; g.fillStyle = '#fff';
  g.fillRect((r.done + r.st) / all * W - 1, 0, 2, H);                                     // where you are
}
function drawWoPanel() {
  const box = $('wo'), list = [...wo.builtIn, ...wo.list];
  box.innerHTML = `<h3>Workouts</h3>
    <label>FTP <input id="wo-ftp" type="number" min="50" max="600" step="5" value="${wo.ftp}"> W
      &nbsp; Max HR <input id="wo-hrmax" type="number" min="120" max="230" step="1" value="${wo.hrmax}"> bpm</label>
    <label><input id="wo-erg" type="checkbox" ${wo.erg ? 'checked' : ''}> Trainer holds the target power (ERG)</label>
    <label><input id="wo-coach" type="checkbox" ${coach.on ? 'checked' : ''}> Coach voice, for workouts that have one</label>
    <label><input id="wo-coachwin" type="checkbox" ${coachWinOn ? 'checked' : ''}> Coach on screen</label>
    <table>${list.map((w, i) => `<tr><td>${esc(w.name)}<br><span class="muted">${mmss(total(w))}${w.coach ? ' · with coach' : ''}</span></td>
      <td><button data-go="${i}">${wo.run && wo.run.w === w ? 'Riding' : 'Ride'}</button>${w.builtIn ? '' : ` <button data-del="${i}" title="Remove">×</button>`}</td></tr>`).join('')}</table>
    <button id="wo-add">Add MyWhoosh workout…</button><input id="wo-file" type="file" accept=".json,application/json" multiple hidden>
    ${wo.run ? ' <button id="wo-end">Stop workout</button>' : ''}
    <div class="muted">${wo.msg ? esc(wo.msg) + '<br>' : ''}Targets are a share of your FTP. Workout files are kept in this browser; you can also drop them on the page.</div>`;
  $('wo-ftp').onchange = e => { wo.ftp = Math.max(50, Math.min(600, +e.target.value || wo.ftp)); e.target.value = wo.ftp; keep.set(FTP_KEY, wo.ftp); bike.at = 0; };
  $('wo-hrmax').onchange = e => { wo.hrmax = Math.max(120, Math.min(230, +e.target.value || wo.hrmax)); e.target.value = wo.hrmax; keep.set(HRMAX_KEY, wo.hrmax); };
  $('wo-erg').onchange = e => { wo.erg = e.target.checked; keep.set(ERG_KEY, wo.erg); bike.at = 0; };
  $('wo-coachwin').onchange = e => { coachWinOn = e.target.checked; keep.set(COACHWIN_KEY, coachWinOn); };
  $('wo-coach').onchange = e => { coach.on = e.target.checked; keep.set(COACH_KEY, coach.on); if (!coach.on) coachStop(); };
  $('wo-add').onclick = () => $('wo-file').click();
  $('wo-file').onchange = e => addWorkouts(e.target.files);
  if ($('wo-end')) $('wo-end').onclick = () => { endWorkout(false); drawWoPanel(); };
  box.querySelectorAll('[data-go]').forEach(b => b.onclick = () => startWorkout(list[+b.dataset.go]));
  box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
    const w = list[+b.dataset.del]; if (wo.run && wo.run.w === w) endWorkout(false);
    wo.list = wo.list.filter(x => x !== w); keep.set(WO_KEY, wo.list); drawWoPanel();
  });
}
async function addWorkouts(files) {
  const said = [];
  for (const f of files) {
    try { const w = fromMyWhoosh(JSON.parse(await f.text())); wo.list = wo.list.filter(x => x.name !== w.name); wo.list.push(w); said.push('Added ' + w.name + '.'); }
    catch (err) { said.push(f.name + ' is not a MyWhoosh workout file.'); }
  }
  if (!keep.set(WO_KEY, wo.list)) said.push('This browser is not letting the page save, so the workouts last only until the page closes.');
  wo.msg = said.join(' '); $('wo').hidden = false; $('wobtn').classList.add('on'); drawWoPanel();
}
$('wobtn').onclick = () => {
  const box = $('wo'); box.hidden = !box.hidden;
  $('wobtn').classList.toggle('on', !box.hidden || !!wo.run);
  if (!box.hidden) { wo.msg = ''; drawWoPanel(); $('log').hidden = true; $('logbtn').classList.remove('on'); }
};
$('wo-skip').onclick = () => { if (wo.run) { nextStep(); drawWorkout(); } };
$('wo-stop').onclick = () => endWorkout(false);
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) addWorkouts(e.dataTransfer.files); });

/* ---------- the coach on screen: a rider on a spin bike, in a small window during workouts ----------
   The figure itself, how it looks and moves, is in coach-figure.js. Here it is loaded, and told each frame what the
   workout is doing. Until it has loaded (or if it cannot be), nothing is drawn. */
const COACHWIN_KEY = 'golden-hour-ride-coachwin';
let coachFig = { listen() {}, line() {}, draw() {} };
addScript('coach-figure.js').then(() => { coachFig = window.makeCoachFigure({ THREE, RoomEnvironment, renderer, box: $('coachwin') }); }).catch(() => {});
const drawCoachFig = dt => {
  const r = wo.run, s = r && r.w.steps[r.i];
  coachFig.draw(dt, {
    show: coachWinOn && !!(r || coach.busy) && !isClean(),
    cadence: r && r.paused ? 45 : cadenceNow() || (s && s.rpm) || 85,
    effort: (r ? fracNow() : null) ?? 0.5,
    talking: coach.busy,
  });
};
let coachWinOn = keep.get(COACHWIN_KEY, true) !== false;

/* ---------- voice: change the weather, or skip, by speaking ---------- */
{
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition, btn = $('voice');
  const WORDS = [                      // the first match in what was heard wins
    [/\b(easier|easy|lighter|less|ease|gear down|shift down|change down|lower gear|down a gear)\b/, () => $('hval').textContent, () => setHills(HILLS * 100 - 20)],
    [/\b(harder|hard|heavier|more|tougher|gear up|shift up|change up|higher gear|up a gear)\b/, () => $('hval').textContent, () => setHills(HILLS * 100 + 20)],
    [/\b(flat|no hills|hills off)\b/, () => $('hval').textContent, () => setHills(0)],
    [/\b(full|real hills|all of it)\b/, () => $('hval').textContent, () => setHills(100)],
    ...(LOOK.weathers.includes('snow') ? [[/\b(snow|snowing|snowy|christmas)\b/, 'Snow', () => setWeather('snow')]] : []),
    [/\b(rain|raining|rainy|storm|wet)\b/, 'Rain', () => setWeather('rain')],
    [/\b(mist|misty|fog|foggy)\b/, 'Mist', () => setWeather('mist')],
    [/\b(overcast|cloud|clouds|cloudy|grey|gray)\b/, 'Overcast', () => setWeather('overcast')],
    [/\b(golden|sun|sunny|sunshine|sunset|clear|evening)\b/, 'Golden', () => setWeather('golden')],
    ...(LAB ? [[/\b(starry|stars|night|painting|van gogh)\b/, 'Starry', () => setWeather('starry')]] : []),
    [/\b(skip|forward|ahead)\b/, 'Skip ahead', () => skip(250)],
    [/\bback\b/, 'Skip back', () => skip(-250)],
    [/\b(hide|hidden)\b/, 'Info hidden', () => setClean(true)],
    [/\b(show|info|display)\b/, 'Info shown', () => setClean(false)]];
  let rec = null, on = false, last = 0;
  const label = t => { btn.textContent = t; btn.classList.toggle('on', on); };
  if (!SR) { btn.title = 'Voice control needs Chrome or Edge'; btn.addEventListener('click', () => label('Voice: needs Chrome')); }
  else btn.addEventListener('click', () => {
    if (on) { on = false; rec.stop(); label('Voice: off'); return; }
    rec = new SR(); rec.continuous = true; rec.interimResults = true; rec.lang = 'en-GB';
    rec.onresult = e => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const heard = e.results[i][0].transcript.toLowerCase(), hit = WORDS.find(w => w[0].test(heard));
        if (hit && performance.now() - last > 2500) { last = performance.now(); hit[2](); label('Voice: ' + (typeof hit[1] === 'function' ? hit[1]() : hit[1])); }
      }
    };
    rec.onend = () => { if (on) { try { rec.start(); } catch (err) {} } };          // the browser stops listening after a silence, so start again
    rec.onerror = e => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { on = false; label('Voice: blocked'); } };
    on = true; rec.start(); label('Voice: listening');
  });
}

/* ---------- sound: wind and tyres from filtered noise ---------- */
let audio = null;
function startAudio() {
  if (audio) return;
  const ac = new AudioContext(), buf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const mk = (type, freq, q) => {
    const src = ac.createBufferSource(); src.buffer = buf; src.loop = true;
    const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ac.createGain(); g.gain.value = 0;
    src.connect(f).connect(g).connect(ac.destination); src.start();
    return { f, g };
  };
  audio = { ac, wind: mk('bandpass', 500, 0.5), tyre: mk('lowpass', 240, 0.8), rain: mk('highpass', 2600, 0.5) };
}
addEventListener('pointerdown', startAudio); addEventListener('keydown', startAudio);

/* ---------- ride ---------- */
const LANE = route.laneOffset ?? -1.75, clock = new THREE.Clock();
const pose = mkPose(), ahead = mkPose(), probe = mkPose(), look = new V3(), sunNdc = new V3(), fwd = new V3();
let lean = 0, phase = 0, grade = 0, huT = 0, first = true;
// scenery mode's weather, in order, and how many seconds each one stays
const SCENE_PLAN = LOOK.scenePlan;
let scene_t = 0, scene_i = 0;
if (SCENERY !== null) { setClean(true); st.target = st.power = 90; if (SCENERY === 'nobars') rig.visible = false; }

/* ---------- overview map, bottom right: the whole course with a red dot where you are ---------- */
const map = { c: $('map'), base: null, size: 0, pt: null };
function mapLayout() {
  const c = map.c, dpr = Math.min(devicePixelRatio, 2), W = c.clientWidth;
  if (!W) return false;
  const px = Math.round(W * dpr);
  if (map.size === px && map.base) return true;
  map.size = px; c.width = c.height = px;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of P) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
  const pad = 14 * dpr, k = (px - 2 * pad) / Math.max(x1 - x0, z1 - z0, 1);
  const ox = (px - (x1 - x0) * k) / 2, oz = (px - (z1 - z0) * k) / 2;
  map.pt = (x, z) => [ox + (x - x0) * k, oz + (z - z0) * k];
  const b = map.base = document.createElement('canvas'); b.width = b.height = px;
  const g = b.getContext('2d'), step = Math.max(1, Math.floor(P.length / 1500));
  g.lineJoin = g.lineCap = 'round';
  g.beginPath();
  for (let i = 0; i < P.length; i += step) { const [x, y] = map.pt(P[i].x, P[i].z); i ? g.lineTo(x, y) : g.moveTo(x, y); }
  const [ex, ey] = map.pt(P[P.length - 1].x, P[P.length - 1].z);
  g.lineTo(ex, ey); if (closed) g.closePath();
  g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 4.5 * dpr; g.stroke();        // a dark edge so the line reads on any sky
  g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 2 * dpr; g.stroke();
  const s0 = at(START, mkPose()), [sx, sy] = map.pt(s0.p.x, s0.p.z);               // the start, as a small ring
  g.beginPath(); g.arc(sx, sy, 3.5 * dpr, 0, Math.PI * 2); g.fillStyle = '#16181a'; g.fill();
  g.lineWidth = 1.5 * dpr; g.strokeStyle = '#fff'; g.stroke();
  return true;
}
function drawMap() {
  if (!mapLayout()) return;
  const g = map.c.getContext('2d'), dpr = Math.min(devicePixelRatio, 2);
  g.clearRect(0, 0, map.size, map.size); g.drawImage(map.base, 0, 0);
  const [x, y] = map.pt(pose.p.x, pose.p.z);
  g.beginPath(); g.arc(x, y, 5 * dpr, 0, Math.PI * 2);
  g.fillStyle = '#ff2d2d'; g.fill(); g.lineWidth = 1.5 * dpr; g.strokeStyle = '#fff'; g.stroke();
}

function tick() {
  const dt = Math.min(clock.getDelta(), 0.05);
  uTime.value += dt;

  // power -> speed: gravity, rolling resistance and air drag
  st.power += (st.target - st.power) * Math.min(1, dt * 3);
  at(st.s, pose);
  // Descents count half, and above 54 km/h the rider feathers the brakes, so speed does not run away downhill.
  const v = st.v;
  st.v = nextSpeed(v, st.power, pose.t.y, dt);
  if (SCENERY !== null) {
    st.v = v + (5 - v) * Math.min(1, dt);                 // a steady 18 km/h, whatever the gradient
    scene_t += dt;
    if (scene_t >= SCENE_PLAN[scene_i][1]) { scene_t = 0; scene_i = (scene_i + 1) % SCENE_PLAN.length; setWeather(SCENE_PLAN[scene_i][0]); }
  }
  st.s = (st.s + st.v * dt) % LEN; st.dist += st.v * dt;
  grade += (pose.t.y * 100 - grade) * Math.min(1, dt * 2);

  // camera: follow the lane, look down the road, lean into bends, rock with the pedals
  at(st.s, pose); at(st.s + 9, ahead); at(st.s + 4, probe);
  uMeadow.value.set(pose.p.x + pose.t.x * 78, pose.p.z + pose.t.z * 78);      // most of the meadow sits in front of you
  const kappa = -(pose.t.z * probe.t.x - pose.t.x * probe.t.z) / 4;
  lean += (Math.atan(st.v * st.v * kappa / 9.81) * 0.55 - lean) * Math.min(1, dt * 3);
  const effort = Math.min(1, st.power / 300);
  phase += dt * Math.PI * 2 * (st.power > 5 ? 60 + Math.min(40, st.power / 8) : 0) / 60;
  const sway = Math.sin(phase);
  camera.position.copy(pose.p).addScaledVector(pose.r, LANE + sway * 0.004 * effort);
  camera.position.y += 1.52;
  look.copy(ahead.p).addScaledVector(ahead.r, LANE); look.y += 0.3;
  camera.lookAt(look);
  camera.rotateZ(-lean);
  const fov = 62 + Math.min(st.v, 20) * 0.75;
  if (Math.abs(fov - camera.fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }

  stepWeather(dt);
  stepWorkout(dt);
  if (st.power >= 10) st.time += dt;                      // riding time: stops while you are not pedalling
  rainU.uVel.value.copy(pose.t).multiplyScalar(st.v);

  // sun shadow box travels with the rider, pushed forward into the view
  sun.target.position.copy(pose.p).addScaledVector(pose.t, 70);
  sun.position.copy(sun.target.position).addScaledVector(sunDir, 350);
  let built = false;
  for (const c of chunks) {
    const d2 = c.c.distanceToSquared(camera.position);
    if (d2 < 230 * 230) { if (!c.mesh && !built) { c.mesh = c.build(); built = true; } }
    else if (c.mesh && d2 > 330 * 330) { scene.remove(c.mesh); c.mesh.dispose(); c.mesh = null; }
  }

  sunNdc.copy(camera.position).addScaledVector(sunDir, 1000).project(camera);
  rays.uniforms.uSunUv.value.set(sunNdc.x * 0.5 + 0.5, sunNdc.y * 0.5 + 0.5);
  rays.uniforms.uAmt.value = 0.25 * wx.rays * smooth(0.1, 0.6, camera.getWorldDirection(fwd).dot(sunDir));
  lens.uniforms.uSpeed.value = Math.min(1, st.v / 22);
  lens.uniforms.uTime.value = uTime.value; lens.uniforms.uRain.value = wx.rain; lens.uniforms.uPaint.value = wx.paint;
  if (audio) {
    const t = audio.ac.currentTime;
    audio.wind.g.gain.setTargetAtTime(Math.min(0.5, st.v * st.v / 400 * 0.35) * coach.duck, t, 0.2);
    audio.wind.f.frequency.setTargetAtTime(300 + st.v * 40, t, 0.2);
    audio.tyre.g.gain.setTargetAtTime(Math.min(0.35, st.v / 15 * 0.25) * coach.duck, t, 0.2);
    audio.rain.g.gain.setTargetAtTime(wx.rain * 0.1 * coach.duck, t, 0.4);
  }

  huT -= dt;
  if (huT <= 0) {
    huT = 0.25;
    drawHeadUnit(st.v * 3.6, st.power);
    $('h-pw').textContent = st.power.toFixed(0);
    const cad = cadenceNow(); $('h-cad').textContent = cad === null ? '–' : cad;
    const hr = hrNow(); $('h-hrbox').hidden = !hrm.dev && hr === null; showHr($('h-hr'), hr);
    drawWorkout();
    drawMap();
    $('h-sp').textContent = (st.v * 3.6).toFixed(1);
    $('h-gr').textContent = (grade >= 0 ? '+' : '') + grade.toFixed(1);
    $('h-di').textContent = (st.dist / 1000).toFixed(2);
    $('h-ti').textContent = mmss(st.time);
  }

  composer.render();
  drawCoachFig(dt);                                        // the coach window, drawn on top during workouts
  if (first) { first = false; $('loading').style.opacity = 0; setTimeout(() => $('loading').remove(), 900); }
  requestAnimationFrame(tick);
}
tick();
