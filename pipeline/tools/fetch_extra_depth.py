#!/usr/bin/env python3
"""Fetch depth data beyond the MN DNR set, for build_extra_contours.py.

    python pipeline/tools/fetch_extra_depth.py pipeline/extra

Needs GDAL command-line tools (gdalwarp, gdal_contour, gdalinfo) and requests.

1. Ontario MNRF "Bathymetry Line" (LIO open data), along the Minnesota border.
   Licence: Open Government Licence - Ontario (use and adapt, also commercially, with the attribution
   "Contains information licensed under the Open Government Licence - Ontario"). Not for navigation.
2. NOAA NCEI Great Lakes bathymetry, Lake Superior 3 arc-second grid (US Government work; credit NOAA NCEI),
   clipped to Minnesota's part of the lake and contoured here.
Writes ontario_bathy_lines.geojson.gz, ontario_bathy_index.geojson.gz, superior_contours.geojson.gz, fetch_report.md.
"""
import gzip, json, os, subprocess, sys, tarfile, time
import requests

out = sys.argv[1] if len(sys.argv) > 1 else "pipeline/extra"
os.makedirs(out, exist_ok=True)
S = requests.Session(); S.headers["User-Agent"] = "IceBuddy depth chart build"
report = ["# Extra depth data fetch", ""]
def say(*a):
    s = " ".join(str(x) for x in a); print(s, flush=True); report.append(s)

LIO = "https://ws.lioservices.lrc.gov.on.ca/arcgis2/rest/services/LIO_OPEN_DATA/LIO_Open01/MapServer"
BBOX = "-95.4,48.0,-89.4,49.4"
def query(layer, post=False, **kw):
    p = {"where": "1=1", "geometry": BBOX, "geometryType": "esriGeometryEnvelope", "inSR": 4326, "outSR": 4326,
         "spatialRel": "esriSpatialRelIntersects", "outFields": "*", "f": "json"}
    p.update({k: v for k, v in kw.items() if v is not None})
    for k in [k for k, v in kw.items() if v is None]: p.pop(k, None)
    err = None
    for _ in range(5):
        try:
            r = (S.post(f"{LIO}/{layer}/query", data=p, timeout=300) if post
                 else S.get(f"{LIO}/{layer}/query", params=p, timeout=300)); r.raise_for_status()
            try:
                j = r.json()
            except ValueError:
                raise RuntimeError(f"HTTP {r.status_code} {r.headers.get('content-type')}: {r.text[:300]!r}")
            if "error" in j:
                raise RuntimeError(str(j["error"])[:300])
            return j
        except Exception as e:
            err = e; print("  retry:", e, flush=True); time.sleep(10)
    raise err

def to_geojson(j):
    fs = []
    for f in j.get("features", []):
        g = f.get("geometry") or {}
        if "paths" in g:
            geom = {"type": "MultiLineString", "coordinates": g["paths"]}
        elif "rings" in g:
            geom = {"type": "Polygon", "coordinates": g["rings"]}
        else:
            geom = None
        fs.append({"type": "Feature", "properties": f.get("attributes", {}), "geometry": geom})
    return {"type": "FeatureCollection", "features": fs}

try:
  say("## Ontario MNRF bathymetry")
  try:
      idx = to_geojson(query(31, returnGeometry="false"))
      json.dump(idx, gzip.open(os.path.join(out, "ontario_bathy_index.geojson.gz"), "wt"))
      say(f"- survey index rows near MN: {len(idx['features'])}")
  except Exception as e:
      say(f"- index failed: {e}")
  ids = set()
  for x in range(-954, -894, 10):            # one-degree by 0.7-degree cells; the service errors on big boxes
      for y in (480, 487):
          env = json.dumps({"xmin": x / 10, "ymin": y / 10, "xmax": x / 10 + 1, "ymax": y / 10 + 0.7,
                            "spatialReference": {"wkid": 4326}})
          try:
              ids |= set(query(30, geometry=env, returnIdsOnly="true", inSR=None, outSR=None)["objectIds"] or [])
          except Exception as e:
              say(f"- cell {x/10},{y/10} failed: {e}")
  ids = sorted(ids)
  say(f"- lines: {len(ids)}")
  feats = []
  for i in range(0, len(ids), 250):
      q = query(30, post=True, objectIds=",".join(map(str, ids[i:i + 250])), geometry=None, geometryType=None, spatialRel=None, inSR=None)
      feats += to_geojson(q)["features"]
  json.dump({"type": "FeatureCollection", "features": feats}, gzip.open(os.path.join(out, "ontario_bathy_lines.geojson.gz"), "wt"))
  if feats:
      say("- fields:", sorted(feats[0]["properties"]))
      d = sorted({f["properties"].get("DEPTH") for f in feats if f["properties"].get("DEPTH") is not None})
      say(f"- DEPTH values ({len(d)}):", d[:40], "...", d[-10:])
      say("- SURVEY_METHOD:", sorted({str(f["properties"].get("SURVEY_METHOD")) for f in feats}))
except Exception as e:
  say(f"- Ontario failed: {e!r}")

def superior():
  say("", "## NOAA NCEI Lake Superior")
  URL = "https://www.ngdc.noaa.gov/mgg/greatlakes/superior/data/geotiff/superior_lld.geotiff.tar.gz"
  tgz = "/tmp/superior.tar.gz"
  with S.get(URL, stream=True, timeout=600) as r:
      r.raise_for_status()
      with open(tgz, "wb") as f:
          for c in r.iter_content(1 << 20): f.write(c)
  tarfile.open(tgz).extractall("/tmp/superior")
  tif = next(os.path.join(dp, f) for dp, _, fs in os.walk("/tmp/superior") for f in fs if f.lower().endswith((".tif", ".tiff")))
  info = json.loads(subprocess.check_output(["gdalinfo", "-json", "-stats", tif]))
  band = info["bands"][0]
  say("- grid:", os.path.basename(tif), info["size"], "min", band.get("minimum"), "max", band.get("maximum"), "nodata", band.get("noDataValue"))
  say("- units/metadata:", json.dumps(info.get("metadata", {}))[:400], band.get("unit"))
  # Minnesota's part of the lake (app outline bbox), with a margin.
  subprocess.check_call(["gdalwarp", "-q", "-overwrite", "-te", "-92.35", "46.65", "-89.40", "48.10", tif, "/tmp/sup_mn.tif"])
  st = json.loads(subprocess.check_output(["gdalinfo", "-json", "-stats", "/tmp/sup_mn.tif"]))["bands"][0]
  lo, hi = st["minimum"], st["maximum"]
  say("- MN clip min/max:", lo, hi)
  sign = -1   # elevation above low water datum in meters: the lake bed is negative (Superior's deepest is -405), land positive
  FT = list(range(10, 101, 10)) + list(range(150, 401, 50))
  levels = [str(round(v, 4)) for v in sorted(sign * ft * 0.3048 for ft in FT)]
  subprocess.check_call(["gdal_contour", "-q", "-a", "elev", "-fl", *levels, "/tmp/sup_mn.tif", "/tmp/sup.geojson"])
  g = json.load(open("/tmp/sup.geojson"))
  for f in g["features"]:
      f["properties"] = {"ft": int(round(abs(f["properties"]["elev"]) / 0.3048))}
  json.dump(g, gzip.open(os.path.join(out, "superior_contours.geojson.gz"), "wt"))
  say(f"- contour lines: {len(g['features'])} at {FT} ft (sign {sign}, meters relative to low water datum, lake bed negative)")

try:
  superior()
except Exception as e:
  say(f"- Superior failed: {e!r}")
open(os.path.join(out, "fetch_report.md"), "w").write("\n".join(report) + "\n")
