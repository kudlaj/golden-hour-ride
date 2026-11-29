"""Rebuild the rideable Alpe d'Huez profile from the supplied Garmin track."""
from bisect import bisect_right
from math import cos, hypot, radians
from pathlib import Path
import xml.etree.ElementTree as ET

root = Path(__file__).resolve().parents[1]
track = ET.parse(root / "COURSE_532746584.gpx")
points = [(float(pt.attrib["lat"]), float(pt.attrib["lon"]), float(pt.findtext("{*}ele")))
          for pt in track.findall(".//{*}trkpt")]
latitudes, longitudes, _ = zip(*points)
lat0 = (min(latitudes) + max(latitudes)) / 2
lon0 = (min(longitudes) + max(longitudes)) / 2

road, distances = [], []
for lat, lon, elevation in points:
    x = 6371000 * cos(radians(lat0)) * radians(lon - lon0)
    z = 6371000 * radians(lat0 - lat)
    step = hypot(x - road[-1][0], z - road[-1][2]) if road else 0
    if road and step < 1:
        continue
    distances.append(distances[-1] + step if road else 0)
    road.append((x, elevation, z))


def elevation_at(distance):
    i = min(len(road) - 2, max(0, bisect_right(distances, distance) - 1))
    t = (distance - distances[i]) / (distances[i + 1] - distances[i])
    return road[i][1] * (1 - t) + road[i + 1][1] * t


# Limit the influence of isolated height jumps on trainer resistance. The two
# envelopes redistribute steep jumps across neighbouring samples in both directions.
lower = [p[1] for p in road]
upper = lower.copy()
for indices, previous in [(range(1, len(road)), -1), (range(len(road) - 2, -1, -1), 1)]:
    for i in indices:
        j = i + previous
        rise = 0.17 * abs(distances[i] - distances[j])
        lower[i] = min(lower[i], lower[j] + rise)
        upper[i] = max(upper[i], upper[j] - rise)
road = [(x, (lo + hi) / 2, z) for (x, _, z), lo, hi in zip(road, lower, upper)]

with (root / "routes/alpe-dhuez/data.js").open("w") as out:
    out.write("// From COURSE_532746584.gpx via tools/build_alpe_dhuez.py (east, elevation, south in metres).\n")
    out.write("window.RIDE_COURSES = window.RIDE_COURSES || {};\nwindow.RIDE_COURSES.alpeDhuez = [\n")
    for (x, _, z), distance in zip(road, distances):
        radius = min(25, distance, distances[-1] - distance)
        elevation = sum(elevation_at(distance + k * radius / 5) for k in range(-5, 6)) / 11
        out.write(f"  [{x:.2f}, {elevation:.2f}, {z:.2f}],\n")
    out.write("];\n")
