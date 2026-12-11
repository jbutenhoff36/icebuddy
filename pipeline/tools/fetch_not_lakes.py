#!/usr/bin/env python3
"""Fetch places that hold water but are not lakes from OpenStreetMap, for the build's exclude_masks.

    python tools/fetch_not_lakes.py regions/mn.json regions/mn_not_lakes.geojson [saved_overpass.json]

DNR files some sewage lagoons, stormwater ponds and industrial basins as "Lake or Pond" or "Artificial
Basin". The build drops any source shape that is at least half inside one of these areas, as a second
check on top of requiring a DNR lake number. Only the mask is used: no OpenStreetMap geometry ends up in the lake data.
Data (c) OpenStreetMap contributors, ODbL.
"""
import json, sys, urllib.parse, urllib.request
import shapely
from shapely.geometry import Polygon, mapping
from shapely.ops import polygonize, unary_union

OVERPASS = "https://maps.mail.ru/osm/tools/overpass/api/interpreter"

def main(region, out, cached=None):
    w, s, e, n = json.load(open(region))["bounds"]
    bb = f"({s},{w},{n},{e})"
    q = (f'[out:json][timeout:300];(nwr["man_made"="wastewater_plant"]{bb};nwr["water"~"^(wastewater|basin)$"]{bb};'
         f'nwr["basin"]{bb};nwr["man_made"~"^(clarifier|oxidation_ditch|reservoir_covered)$"]{bb};'
         f'nwr["landuse"~"^(basin|landfill|aquaculture)$"]{bb};nwr["industrial"="mine"]{bb};);out geom;')
    if cached:   # a saved Overpass answer, when the server is busy
        d = json.load(open(cached))
    else:
        d = json.load(urllib.request.urlopen(OVERPASS + "?data=" + urllib.parse.quote(q), timeout=300))
    feats = []
    for el in d["elements"]:
        t = el.get("tags", {})
        if el["type"] == "way" and len(el.get("geometry", [])) >= 4:
            g = Polygon([(p["lon"], p["lat"]) for p in el["geometry"]])
        elif el["type"] == "relation":
            lines = [[(p["lon"], p["lat"]) for p in m["geometry"]] for m in el.get("members", [])
                     if m.get("geometry") and m.get("role") == "outer"]
            g = unary_union(list(polygonize(lines))) if lines else None
        else:
            continue
        if g is None or g.is_empty:
            continue
        kind = ("wastewater" if t.get("man_made") in ("wastewater_plant", "clarifier", "oxidation_ditch") or t.get("water") == "wastewater"
                or t.get("basin") in ("wastewater", "settling", "evaporation") else
                "stormwater" if t.get("basin") in ("retention", "detention", "infiltration") or t.get("water") == "basin" or t.get("landuse") == "basin" else
                t.get("landuse") or t.get("industrial") or t.get("basin") or "other")
        feats.append({"type": "Feature", "properties": {"kind": kind, "osm": f"{el['type']}/{el['id']}"},
                      "geometry": mapping(shapely.set_precision(shapely.make_valid(g).simplify(0.00002), 1e-6))})
    json.dump({"type": "FeatureCollection", "features": feats}, open(out, "w"), separators=(",", ":"))
    from collections import Counter
    print(f"{len(feats)} areas -> {out}", Counter(f["properties"]["kind"] for f in feats))

if __name__ == "__main__":
    main(*sys.argv[1:4])
