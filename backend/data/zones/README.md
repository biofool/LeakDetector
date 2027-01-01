# Council zone boundaries

`ta-2026-clipped.geojson` — 67 NZ territorial-authority polygons, simplified to
0.0005° (~50 m) with GEOS coverage simplification through shapely. Shared
borders stay edge-matched. Sourced from Stats NZ's open ArcGIS FeatureServer.

PostGIS `ST_CoverageSimplify` was considered and rejected for this refresh:
the local `postgis/postgis:16-3.4` image and the production deploy image
`postgis/postgis:16-3.5` are both Debian builds compiled against GEOS 3.9,
while PostGIS coverage functions need GEOS 3.12+. shapely 2.1+ wheels carry a
new enough GEOS and perform the same coverage-preserving simplification.

## Refresh

Run from `backend/`. The Python environment needs shapely 2.1+.

```bash
# fetch full-resolution source (raw/ is gitignored)
mkdir -p data/zones/raw
curl -sL "https://services2.arcgis.com/vKb0s8tBIA3bdocZ/arcgis/rest/services/Territorial_Authority_2026/FeatureServer/0/query?where=1%3D1&outFields=TA2026_V1_00_NAME&outSR=4326&f=geojson" -o data/zones/raw/ta-2026.geojson

# coverage-simplify, then measure holes and overlaps in the output
python3 scripts/simplify-zones-coverage.py data/zones/raw/ta-2026.geojson data/zones/ta-2026-clipped.geojson
python3 scripts/check-zone-coverage.py data/zones/ta-2026-clipped.geojson

# optional source baseline — slow because the raw file is ~97 MB
python3 scripts/check-zone-coverage.py data/zones/raw/ta-2026.geojson

# import into postgres (creates one council + zone per TA)
npm run zones
```

Feature properties used: `TA2026_V1_00_NAME` → `councils.name` → zone named
after the council. `Area Outside Territorial Authority` is skipped. Alert
recipients stay empty — fill `alert_emails` per council during a pilot.

The coverage check reports holes inside the union and overlapping council
pairs. Some holes are real source-data gaps (for example lakes), so compare
the output with the raw baseline instead of expecting zero. Runtime lookup
also has a nearest-zone fallback within 100 m, so a thin residual border gap
does not reject a report (#79).

Source: Stats NZ Geographic Data Service / ArcGIS Hub, "Territorial Authority
2026" feature service (item `b7f8726da7f6467a9cb42221b0013938`). Check
https://datafinder.stats.govt.nz/ for the current year's layer.
