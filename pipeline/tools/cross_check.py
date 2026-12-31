#!/usr/bin/env python3
"""Cross-check suspect basins against other water databases before removing them.

    python tools/cross_check.py dist/mn/lake_outlines.geojsonl ids.txt --out cross_check.csv

For each id listed in ids.txt (one per line, e.g. mn:04046500 or mn:u120542), it measures how much of
the outline is covered by open water in three independent sources:

- nhd: USGS National Hydrography Dataset waterbodies (hydro.nationalmap.gov, layer 12), Lake/Pond
  (FType 390) and Reservoir (436). Swamp/Marsh (466) is reported separately as nhd_marsh.
- nwi: US Fish and Wildlife Service National Wetlands Inventory, wetland types "Lake" and
  "Freshwater Pond" (open water), not emergent or forested wetland.
- osm: OpenStreetMap natural=water (any water=* except wastewater), via the Overpass mirror.

A basin that any source maps as open water over 25% or more of its outline is "known water" and
should be kept even if one aerial photo shows it dry. NHD's small lakes were often digitised from
the same 1970s topo maps as DNR's, so a lone NHD hit on a basin that is plainly a field is worth a
second look rather than an automatic keep. Data: USGS NHD (public domain), USFWS NWI (public
domain), (c) OpenStreetMap contributors, ODbL. Only overlap shares are kept, never their geometry.
"""
import argparse, json, time, urllib.parse, urllib.request, concurrent.futures as cf
import geopandas as gpd, shapely
from shapely.geometry import shape, Polygon
from shapely.ops import polygonize, unary_union

NHD = "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/12/query"
NWI = "https://fwspublicservices.wim.usgs.gov/wetlandsmapservice/rest/services/Wetlands/MapServer/0/query"
OVERPASS = "https://maps.mail.ru/osm/tools/overpass/api/interpreter"

def get(url, data=None, tries=4):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers={"User-Agent": "lake-cross-check"})
            return json.load(urllib.request.urlopen(req, timeout=180))
        except Exception:
            time.sleep(2 + 4 * k)

def arcgis(url, geom, fields, where="1=1"):
    x0, y0, x1, y1 = geom.bounds
    q = dict(where=where, geometry=f"{x0},{y0},{x1},{y1}", geometryType="esriGeometryEnvelope", inSR=26915,
             outSR=26915, spatialRel="esriSpatialRelIntersects", outFields=fields, returnGeometry="true", f="geojson")
    d = get(url + "?" + urllib.parse.urlencode(q))
    if d is None:
        return None
    out = []
    for f in d.get("features", []):
        try:
            out.append((f["properties"], shapely.make_valid(shape(f["geometry"]))))
        except Exception:
            pass
    return out

def share(geom, parts):
    if parts is None:
        return None
    if not parts:
        return 0.0
    return float(geom.intersection(unary_union(parts)).area / geom.area)

def check(geom):
    nhd = arcgis(NHD, geom, "ftype")
    nwi = arcgis(NWI, geom, "WETLAND_TYPE", "WETLAND_TYPE IN ('Lake','Freshwater Pond')")
    lp = None if nhd is None else [g for p, g in nhd if (p.get("ftype") or p.get("FTYPE")) in (390, 436)]
    mr = None if nhd is None else [g for p, g in nhd if (p.get("ftype") or p.get("FTYPE")) == 466]
    return share(geom, lp), share(geom, mr), share(geom, None if nwi is None else [g for _, g in nwi])

def osm_water(g4326):
    """OSM water polygons near the given basins, in one Overpass call per 40 basins."""
    polys = []
    items = list(g4326.items())
    for i in range(0, len(items), 40):
        clauses = "".join(f'way["natural"="water"]({b[1]-.002},{b[0]-.003},{b[3]+.002},{b[2]+.003});'
                          f'relation["natural"="water"]({b[1]-.002},{b[0]-.003},{b[3]+.002},{b[2]+.003});'
                          for _, g in items[i:i + 40] for b in [g.bounds])
        d = get(OVERPASS, data=urllib.parse.urlencode({"data": f"[out:json][timeout:300];({clauses});out geom;"}).encode())
        for el in (d or {}).get("elements", []):
            if el.get("tags", {}).get("water") == "wastewater":
                continue
            if el["type"] == "way" and len(el.get("geometry", [])) >= 4:
                polys.append(Polygon([(p["lon"], p["lat"]) for p in el["geometry"]]))
            elif el["type"] == "relation":
                lines = [[(p["lon"], p["lat"]) for p in m["geometry"]] for m in el.get("members", [])
                         if m.get("geometry") and m.get("role") == "outer"]
                if lines:
                    polys.append(unary_union(list(polygonize(lines))))
        time.sleep(2)
    return gpd.GeoSeries([shapely.make_valid(p) for p in polys if not p.is_empty], crs=4326).to_crs(26915)

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("outlines"); ap.add_argument("ids"); ap.add_argument("--out", default="cross_check.csv")
    a = ap.parse_args()
    want = {l.strip() for l in open(a.ids) if l.strip()}
    fs = [json.loads(l) for l in open(a.outlines)]
    fs = [f for f in fs if f["properties"]["id"] in want]
    g = gpd.GeoDataFrame.from_features(fs, crs=4326); g["id"] = [f["properties"]["id"] for f in fs]
    g = g.set_index("id")
    u = g.geometry.to_crs(26915)
    with cf.ThreadPoolExecutor(8) as ex:
        res = list(ex.map(check, u))
    g["nhd"], g["nhd_marsh"], g["nwi"] = zip(*res)
    osm = osm_water(g.geometry)
    sidx = osm.sindex
    g["osm"] = [share(geom, list(osm.iloc[sidx.query(geom)])) for geom in u]
    g["known_water"] = [max((v or 0) for v in (r.nhd, r.nwi, r.osm)) >= 0.25 for r in g.itertuples()]
    g.drop(columns="geometry").round(3).to_csv(a.out)
    print(f"{len(g)} basins, {int(g.known_water.sum())} mapped as open water by NHD, NWI or OSM; "
          f"{int(g[['nhd', 'nwi']].isna().any(axis=1).sum())} lookups failed")

if __name__ == "__main__":
    main()
