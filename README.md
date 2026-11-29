# Golden Hour Ride

A proof-of-concept indoor cycling ride that runs in the browser (Three.js, plain ES modules, no build step).

Live: https://golden-hour-ride.space.fast/ · Leckhampton loop: https://golden-hour-ride.space.fast/?route=leckhampton

## What's in it

- Four courses: an invented mountain valley, a fictional Scottish Highlands loop through lochside pines and heather moorland (`?route=highlands`), and a real 11.9 km Leckhampton loop built from Environment Agency lidar, dressed as the 19th-century hill (sheep, hay stooks, quarry smoke), plus the 15.2 km Alpe d’Huez climb from the supplied Garmin track (`?route=alpe-dhuez`).
- Four looks: Golden, Overcast, Rain and Mist. Buttons at the top, keys 1–4, or by voice. (A fifth, Starry, is still being worked on: it only appears on a local copy, on key 5.)
- A Christmas ride: add `?theme=christmas` to the valley course for a snowy evening, with falling snow, fairy lights in the pines and lit chalets. It adds a Snow look; say "snow" to bring it back.
- Scenery mode: add `?scenery` and the ride drifts along on its own at a steady pace with nothing on screen, the weather slowly changing, for leaving on in the background. `?scenery=nobars` also hides the handlebars, for filming.
- Skip forward and back 250 m with the arrow keys.
- Full screen: the Full screen button or the F key; F, the button or Esc leave it. (Not on iPhone, where Safari has no full screen for pages.)
- Hide everything on screen for a clean view: the Hide info button, the H key, or say "hide". Press H, click, or say "show" to bring it back.
- Power from a slider, or from a Bluetooth trainer (Chrome or Edge). If the trainer supports resistance control (FTMS, or Bkool's own Bluetooth control on a Bkool Smart Pro 3 / Zycle Smart ZPro), the ride also sends it the road gradient, so climbs feel harder; the button shows "Trainer: power and gradient" or "Trainer: power only". The trainer feels half the road gradient by default; the − and + buttons beside the trainer button change that in steps of 10 %, from off to the full gradient, and the choice is kept in the browser (`?hills=` sets it for one visit). With voice on, say "easier" or "harder" to move it by 20 %, "flat" for off, or "full" for all of it. The last trainer is remembered: the button reads "Reconnect trainer" and rejoins it without the browser's device list where Chrome allows that, and a dropped connection is retried automatically.
- A coach on screen during workouts: a small 3D window with a rider on a spin bike, seen from the front, who pedals at your cadence, leans in harder in the efforts, looks at you and talks along with the coach's voice, blinks, and smiles and raises a fist on the lively lines. He is drawn like a film cartoon, under a blue sky: a big round head with large amber eyes that glance about, thick brows, rosy cheeks and a wide smile; smooth one-piece arms, legs and body; soft skin, and light reflected in the eyes, the helmet and the steel. Turn it off with "Coach on screen" in the Workout panel.
- Heart rate from any Bluetooth heart-rate monitor (chest strap or armband, Chrome or Edge): the Heart rate button connects it, the bpm appears with the other numbers and in the workout panel, and a second click disconnects it. The last monitor is remembered and rejoined without the browser's device list where Chrome allows that, and a dropped connection is retried.
- Workouts: the Workout button lists them; add MyWhoosh workout files (.json) with "Add MyWhoosh workout…" or by dropping them on the page. Set your FTP there. While you ride one, a panel shows the target power, your 3-second average in green (within 5 % or 10 W) or red, the time left in the step and the workout, the target cadence (and your own, in green or red within 5 rpm, when the trainer or power meter reports it) and the workout's shape. With "Trainer holds the target power (ERG)" on, a controllable trainer holds each target; otherwise it keeps following the road. The clock waits while you are not pedalling.
- Descents count half in the speed model and the rider brakes above 54 km/h, so downhill speed stays sensible.

## Run it locally

```bash
python3 -m http.server 8791
```

Then open http://localhost:8791/. The page needs a web server: opened straight from disk, the browser won't load its modules.

The tests cover the parts that don't need a browser (physics, trainer and heart-rate packets, workouts) and need only Node:

```bash
node --test tests/*.test.js
```

## Layout

- `index.html`, `style.css` – the page and its look.
- `src/main.js` – the ride: sky, weather, road surface, grass, trainer, workouts. Everything that is the same on every route. Being split up step by step into modules beside it:
  - `src/util/` – noise and random numbers, small maths, browser storage, page helpers.
  - `src/sim/physics.js` – power and gradient to speed.
  - `src/devices/protocol.js` – the Bluetooth packets: FTMS, Bkool, Cycling Power, Heart Rate.
  - `src/training/workout.js` – reading MyWhoosh files and the step and target logic.
- `tests/` – Node tests for the modules above.
- `coach-figure.js` – the coach on screen: how the figure looks and moves. The ride loads it, and tells it each frame the cadence, the effort and whether the coach is speaking.
- `assets/` – the photo textures every route shares.
- `routes/` – the routes, one folder each, so adding or removing a route means adding or removing its folder and nothing else:

  ```
  routes/
    valley/
      route.js          the invented valley, and its Christmas theme
    alpe-dhuez/
      route.js          the Alpine climb and its scenery
      data.js           projected Garmin track and elevations
    highlands/
      route.js          the fictional Highland loch loop
    leckhampton/
      route.js          the Leckhampton Hill loop
      data.js, osm.js   its road, ground and map data, written by tools/build_leckhampton*.py
    _template/
      route.js          a commented example to copy for a new route
  ```

  `?route=<folder>` rides one (`?course=` still works); the Course button goes on to the next. Folders starting with `_` are not routes. As with the workouts, the page finds the routes from the folder listing, and `deploy.sh` writes a `routes/index.json` for the published site.
  A `route.js` is a plain script (not a module) that adds itself to `window.RIDE_ROUTES` under its folder's name. Each of its functions is handed `ctx`: three.js, the scene, the noise and random helpers, and, as the world is built, the road and the ground. It can set:

  - `name`, `short` (on the Course button and in the ride log), `loading` (the line on the loading screen), `start` (metres along the road where the ride begins) and `credit`.
  - `load(ctx)`: optional; fetch the route's own files from `ctx.dir` with `ctx.addScript`.
  - `road(ctx)`: the road as a closed loop of `[x, y, z]` points in metres (y up). It is smoothed into a curve. Set `closed: false` for a point-to-point road that restarts at the beginning after the finish.
  - `terrain(ctx)`: `{ size, cells, height(x, z), blend, shadowBake }`: a square of ground `size` metres across in `cells` steps, its height at any point, how many metres out the ground eases down to meet the road (`blend: [near, far]`), and where to bake ridge shadows that the live shadows don't reach (0 to 1).
  - `look`: how it looks. `sun` (`elev`, `az`), `sky` (`turbidity`, `rayleigh`), `hemi` (sky and ground light colours), `snow` (snow on the ground and the verges), `grass` (verge grass and meadow), `snowLine`, `weathers` (which weather buttons it offers), `weather` (the one to begin in), `presets` (changes to a weather, e.g. `{ golden: { sun: 8 } }`) and `scenePlan` (the weather in scenery mode). Anything left out keeps the valley's setting.
  - `themes`: other looks chosen with `?theme=`, each a `look` laid over the route's own, e.g. the valley's `christmas`. `ctx.theme` says which one is on.
  - `scenery(ctx)`: everything else on the route: woods, buildings, animals, smoke. Add meshes to `ctx.scene`. Shared pieces to build with: `ctx.trees.pine({ snow })` or `ctx.trees.broadleaf()`, then `ctx.trees.plant(kind, spots)`; `ctx.stamp(x, z, r, amt)` to cut the meadow grass short (pasture, stubble); `ctx.tintGround(x, z, r, colour)` to recolour the ground; and `ctx.lights` for glowing points. `ctx.meshH(x, z)` is the ground's height and `ctx.nearRoad(x, z)` the distance to the road.

  To start a new route, copy `routes/_template/` to a new folder and follow the notes in its `route.js`: a short, commented example (an oval through farmland, with clumps of trees and kilometre posts) that uses each of these. Try it as it is with `?route=_template`. A route's own textures or images go in its folder and load from `ctx.dir`. When you change a `route.js` on the published site, bump `ROUTE_V` in `src/main.js` so browsers fetch the new copy.
- `workouts/` – the workouts that come with the ride, one folder each, so adding or removing a workout means adding or removing its folder and nothing else:

  ```
  workouts/
    sweet-spot-3x10/
      workout.json      the MyWhoosh workout file
      coach.json        optional: the spoken coach
      audio/            the coach's clips, written by tools/build_coach_audio.py
    _shared/            spoken numbers used by every workout with the same voice
  ```

  Folders starting with `_` are not workouts. The page finds the workouts from the folder listing that `python3 -m http.server` shows; `deploy.sh` writes a `workouts/index.json` for the published site, where there is no listing.
  A workout can have a spoken coach in `coach.json`: lines timed within each step (`at` seconds from its start, or `before_end`), a `finish` line, and `feedback` pools of short remarks for power too high or low, cadence too high or low, and praise. `rules` set how long you must be off target before a remark (8 s), the least time between remarks (30 s) and the quiet at the start of each step. Speak the lines with Kyutai Pocket TTS (CPU only; the first run downloads the model):

  ```bash
  uv run tools/build_coach_audio.py workouts/sweet-spot-3x10
  ```

  `checkins` make the coach read out live numbers every few minutes (`every`, from `first_after` seconds in), taking turns between heart rate ("Let's look at your heart rate. 142 beats per minute. That is very solid.") and power with cadence. Each is put together from short clips: a phrase, a number, a unit and a verdict. Heart rate is judged against Max HR in the Workout panel and the step's intensity; power against the target. The numbers (30–220, then watts in fives to 600) are spoken once per voice into a shared `workouts/_shared/numbers-…/` folder.
  `voice` is a built-in pocket-tts voice (alba, eve, marius, …) or a voice file in the project, such as `voices/announcer.safetensors` made with `uvx pocket-tts export-voice <audio> voices/announcer.safetensors` (exporting needs Kyutai's gated voice-cloning weights; using the file does not). Export it with the same `--language` as the coach file.
  It writes small .m4a clips and a `manifest.json` to the workout's `audio/` folder, and only re-speaks lines that changed. A line with no clip is read by the browser's own voice. The Coach voice checkbox in the Workout panel turns it off.
- `tools/` – scripts that build the Leckhampton route's data, and `trainer-probe.html` for finding out how a trainer talks over Bluetooth.
- `deploy.sh` – publishes to Spacefast.

## Credits

- Textures: Poly Haven (CC0).
- Terrain: Environment Agency LiDAR Composite DTM, Open Government Licence v3.0.
- Roads, woodland and field boundaries: © OpenStreetMap contributors, ODbL.
- 3D engine: Three.js (MIT), loaded from jsDelivr.

## Licence

The code is released under the MIT licence: see `LICENSE`. Use it, change it, build your own ride.

The MIT licence covers the code only. The route data in `routes/leckhampton/data.js` and `routes/leckhampton/osm.js` is derived from the sources credited above and stays under their terms: the Open Government Licence v3.0 for the terrain and the ODbL for the OpenStreetMap data. If you share or adapt that data, keep those credits.
