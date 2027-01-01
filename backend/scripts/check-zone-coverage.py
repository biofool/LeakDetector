#!/usr/bin/env python3
"""Measure holes and overlaps in a polygon-coverage GeoJSON (#79).

Read-only quality gate for the yearly boundary refresh. Requires shapely 2.x.
Writes an audit JSON under backend/data/audit/ by default when run from
backend/; pass --audit-json to choose the path or --no-audit to disable it.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    from shapely.geometry import Polygon, shape
    from shapely.ops import unary_union
except ImportError as e:  # dependency absence must not fail silently
    print("ERROR: shapely 2.x is required (python3 -m pip install shapely)", file=sys.stderr)
    raise SystemExit(2) from e

EARTH_KM_PER_DEG_LAT = 110.574
EARTH_KM_PER_DEG_LNG_AT_EQUATOR = 111.320


def approx_area_km2(geom) -> float:
    """Approximate small lon/lat polygon areas; sufficient for thin slivers."""
    lat = geom.centroid.y if not geom.is_empty else -41.0
    return geom.area * EARTH_KM_PER_DEG_LAT * EARTH_KM_PER_DEG_LNG_AT_EQUATOR * math.cos(math.radians(lat))


def measure(path: Path) -> dict:
    data = json.loads(path.read_text())
    features = data.get("features", [])
    rows = []
    invalid = []
    for i, feature in enumerate(features):
        geom = shape(feature["geometry"])
        name = str(feature.get("properties", {}).get("TA2026_V1_00_NAME") or feature.get("properties", {}).get("name") or f"feature-{i}")
        if name == "Area Outside Territorial Authority":
            continue  # not a council zone; the importer skips it too
        rows.append((name, geom))
        if not geom.is_valid:
            invalid.append(name)

    union = unary_union([geom for _, geom in rows])
    polygons = list(union.geoms) if union.geom_type == "MultiPolygon" else [union]
    holes = []
    for poly in polygons:
        for ring in poly.interiors:
            hole = Polygon(ring)
            holes.append({"area_km2": approx_area_km2(hole), "lng": hole.centroid.x, "lat": hole.centroid.y})
    holes.sort(key=lambda h: h["area_km2"], reverse=True)

    overlaps = []
    for i, (name_a, geom_a) in enumerate(rows):
        for name_b, geom_b in rows[i + 1:]:
            if not geom_a.intersects(geom_b):
                continue
            inter = geom_a.intersection(geom_b)
            if inter.area <= 1e-12:
                continue
            overlaps.append({
                "a": name_a,
                "b": name_b,
                "area_km2": approx_area_km2(inter),
            })
    overlaps.sort(key=lambda o: o["area_km2"], reverse=True)

    return {
        "file": str(path),
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "feature_count": len(rows),
        "skipped_non_council_features": len(features) - len(rows),
        "invalid_polygon_count": len(invalid),
        "invalid_polygons": invalid,
        "union_hole_count": len(holes),
        "union_hole_area_km2": round(sum(h["area_km2"] for h in holes), 4),
        "largest_union_holes": [{**h, "area_km2": round(h["area_km2"], 5)} for h in holes[:10]],
        "overlap_pair_count": len(overlaps),
        "overlap_area_km2": round(sum(o["area_km2"] for o in overlaps), 4),
        "largest_overlaps": [{**o, "area_km2": round(o["area_km2"], 5)} for o in overlaps[:10]],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("geojson", type=Path)
    parser.add_argument("--audit-json", type=Path, help="audit output path")
    parser.add_argument("--no-audit", action="store_true", help="do not write an audit JSON")
    args = parser.parse_args()

    result = measure(args.geojson)
    print(json.dumps(result, indent=2))

    if not args.no_audit:
        audit = args.audit_json
        if audit is None:
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            audit = Path("data/audit") / f"zone_coverage_{stamp}.json"
        audit.parent.mkdir(parents=True, exist_ok=True)
        audit.write_text(json.dumps(result, indent=2) + "\n")
        print(f"audit: {audit}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
