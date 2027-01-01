#!/usr/bin/env python3
"""Coverage-aware simplification for Stats NZ territorial-authority GeoJSON.

Uses GEOS coverage simplification through shapely 2.1+ so shared borders stay
edge-matched (#79). PostGIS's ST_CoverageSimplify is not usable in the Debian
postgis/postgis:16-3.4/16-3.5 images because they compile PostGIS against
GEOS 3.9, while coverage functions require GEOS 3.12+.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    import shapely
    from shapely.geometry import MultiPolygon, shape
except ImportError as e:  # dependency absence must not fail silently
    print("ERROR: shapely 2.1+ with GEOS 3.12+ is required", file=sys.stderr)
    raise SystemExit(2) from e

OUTSIDE = "Area Outside Territorial Authority"


def feature_name(feature: dict) -> str:
    props = feature.get("properties", {})
    return str(props.get("TA2026_V1_00_NAME") or props.get("name") or "")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--tolerance", type=float, default=0.0005,
                        help="simplification tolerance in degrees (~0.0005 ≈ 50 m)")
    parser.add_argument("--dry-run", action="store_true", help="measure and validate without writing output")
    parser.add_argument("--audit-json", type=Path, help="audit output path")
    args = parser.parse_args()
    if args.tolerance <= 0:
        parser.error("--tolerance must be positive")

    major, minor = (int(part) for part in shapely.__version__.split(".")[:2])
    if (major, minor) < (2, 1) or not hasattr(shapely, "coverage_simplify"):
        print(f"ERROR: shapely {shapely.__version__} lacks coverage_simplify; need shapely 2.1+", file=sys.stderr)
        return 2

    data = json.loads(args.input.read_text())
    features = [f for f in data.get("features", []) if feature_name(f) and feature_name(f) != OUTSIDE]
    if not features:
        print(f"ERROR: {args.input}: no territorial-authority features", file=sys.stderr)
        return 1
    geoms = [shape(f["geometry"]) for f in features]
    invalid = [feature_name(f) for f, geom in zip(features, geoms) if not geom.is_valid]
    if invalid:
        print(f"ERROR: input has invalid polygons: {', '.join(invalid)}", file=sys.stderr)
        return 1
    if not shapely.coverage_is_valid(geoms):
        print("ERROR: input is not an edge-matched non-overlapping coverage; refusing coverage simplification", file=sys.stderr)
        return 1

    simplified_raw = shapely.coverage_simplify(geoms, args.tolerance)
    # GEOS can collapse a single-part MultiPolygon to Polygon. The database
    # column is geometry(MultiPolygon, 4326), so normalise the type without
    # changing coordinates or topology.
    simplified = [MultiPolygon([geom]) if geom.geom_type == "Polygon" else geom for geom in simplified_raw]
    if any(geom.geom_type != "MultiPolygon" for geom in simplified):
        print("ERROR: simplified output contains a non-polygonal geometry", file=sys.stderr)
        return 1
    out_invalid = [feature_name(f) for f, geom in zip(features, simplified) if not geom.is_valid]
    if out_invalid:
        print(f"ERROR: simplified output has invalid polygons: {', '.join(out_invalid)}", file=sys.stderr)
        return 1
    if not shapely.coverage_is_valid(simplified):
        print("ERROR: simplified output is not a valid coverage", file=sys.stderr)
        return 1

    out = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"TA2026_V1_00_NAME": feature_name(f), "name": feature_name(f)},
                "geometry": json.loads(shapely.to_geojson(geom)),
            }
            for f, geom in zip(features, simplified)
        ],
    }
    audit = {
        "input": str(args.input),
        "output": str(args.output),
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "tolerance_degrees": args.tolerance,
        "feature_count": len(features),
        "input_points": int(sum(shapely.get_num_coordinates(g) for g in geoms)),
        "output_points": int(sum(shapely.get_num_coordinates(g) for g in simplified)),
        "shapely_version": shapely.__version__,
        "geos_version": shapely.geos_version_string,
        "dry_run": args.dry_run,
    }
    print(json.dumps(audit, indent=2))

    audit_path = args.audit_json
    if audit_path is None:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        audit_path = Path("data/audit") / f"zone_simplify_{stamp}.json"
    audit_path.parent.mkdir(parents=True, exist_ok=True)
    audit_path.write_text(json.dumps(audit, indent=2) + "\n")

    if not args.dry_run:
        args.output.write_text(json.dumps(out, separators=(",", ":")) + "\n")
        print(f"wrote {len(features)} zones to {args.output}")
    print(f"audit: {audit_path}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
