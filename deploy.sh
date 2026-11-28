#!/bin/sh
# Publish the ride to Spacefast. Rebuilds dist/ from the live page, its routes and workouts,
# keeping dist/.spacefast so each publish updates the same space.
# Left out on purpose: the old index.v*.html backups, the tools/ scripts, and assets/textures.js
# (a 21 MB embedded copy of the textures, only needed when the page is opened straight from disk).
set -e
cd "$(dirname "$0")"
mkdir -p dist/assets
find dist -mindepth 1 -maxdepth 1 ! -name .spacefast -exec rm -rf {} +
mkdir -p dist/assets
cp index.html coach-figure.js dist/
cp assets/*.jpg dist/assets/
# Each workout is a folder in workouts/ (workout.json, and coach.json and audio/ if it has a coach); _shared holds the
# spoken numbers. A web server can't list a folder, so index.json names the workouts for the page.
mkdir -p dist/workouts && cp -R workouts/ dist/workouts/
find dist/workouts -name '___*' -exec rm -rf {} +                   # set-aside copies
( cd workouts && for d in */; do d=${d%/}; case $d in _*) continue;; esac; [ -f "$d/workout.json" ] && printf '%s\n' "$d"; done ) |
  python3 -c 'import json,sys; print(json.dumps([l.strip() for l in sys.stdin if l.strip()], indent=2))' > dist/workouts/index.json
# Each route is a folder in routes/ holding route.js and whatever data it loads; folders starting with _ are not routes.
# As with the workouts, index.json names them for the Course button.
mkdir -p dist/routes && cp -R routes/ dist/routes/
( cd routes && for d in */; do d=${d%/}; case $d in _*) continue;; esac; [ -f "$d/route.js" ] && printf '%s\n' "$d"; done ) |
  python3 -c 'import json,sys; print(json.dumps([l.strip() for l in sys.stdin if l.strip()], indent=2))' > dist/routes/index.json
sf publish dist -y -m "${1:-Update}"
