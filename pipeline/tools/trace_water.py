#!/usr/bin/env python3
"""Trace open water the source data is missing from USGS NAIP imagery, for a region's "patches" file.

    python tools/trace_water.py SOURCE --name "Warroad River" --kind "Riverine polygon" \
        --box 329950,5418700,331700,5419700 --minus-objectid 140489 --join-kinds "Riverine polygon" \
        --out regions/mn_patches.geojson

--box is in UTM 15N meters. Dark pixels (water) inside the box become one shape: the largest
connected piece, with gaps under bridges closed. --minus-objectid cuts away a source shape it should
not overlap (here Lake of the Woods). --join-kinds adds the source's own shapes inside the box first,
so the patch joins up with them. The patch is appended to --out (replacing one with the same name).
Check the preview PNG it writes against the imagery before committing.
"""
import argparse, io, json, os, urllib.request
import numpy as np, geopandas as gpd, shapely
from PIL import Image
from scipy import ndimage
from rasterio import features
from rasterio.transform import from_origin
from shapely.geometry import shape, box, Polygon

EXPORT = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export"

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source"); ap.add_argument("--name", required=True); ap.add_argument("--kind", default="Riverine polygon")
    ap.add_argument("--box", required=True); ap.add_argument("--minus-objectid", type=int, action="append", default=[])
    ap.add_argument("--join-kinds", action="append", default=[]); ap.add_argument("--threshold", type=float, default=65)
    ap.add_argument("--pixel", type=float, default=1.5); ap.add_argument("--close-m", type=float, default=15)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    x0, y0, x1, y1 = map(float, a.box.split(","))
    pad = 300
    ex = (x0 - pad, y0 - pad, x1 + pad, y1 + pad)
    w, h = int((ex[2] - ex[0]) / a.pixel), int((ex[3] - ex[1]) / a.pixel)
    url = f"{EXPORT}?bbox={','.join(map(str, ex))}&bboxSR=26915&imageSR=26915&size={w},{h}&format=png32&f=json"
    meta = json.load(urllib.request.urlopen(url, timeout=120))
    e = meta["extent"]
    img = np.asarray(Image.open(io.BytesIO(urllib.request.urlopen(meta["href"], timeout=120).read())).convert("RGB")).astype(float)
    px = (e["xmax"] - e["xmin"]) / img.shape[1]
    water = img.mean(axis=2) < a.threshold
    water = ndimage.binary_closing(ndimage.binary_opening(water, iterations=2), iterations=3)
    tr = from_origin(e["xmin"], e["ymax"], px, px)
    parts = [shape(g) for g, v in features.shapes(water.astype("uint8"), mask=water, transform=tr) if v == 1]
    parts = [p for p in parts if p.area > 2000]
    src = gpd.read_file(a.source, bbox=ex).to_crs(26915)
    clip = box(x0, y0, x1, y1)
    if a.join_kinds:
        parts += [g.intersection(clip) for g in src[src.wb_class.isin(a.join_kinds)].geometry]
    g = shapely.union_all(parts).buffer(a.close_m).buffer(-a.close_m).intersection(clip)
    for oid in a.minus_objectid:
        g = g.difference(src[src.objectid == oid].geometry.union_all())
    g = max(getattr(g, "geoms", [g]), key=lambda p: p.area)
    g = Polygon(g.exterior, [r for r in g.interiors if Polygon(r).area > 800]).simplify(1.5)
    print(f"{a.name}: {g.area / 4046.86:.1f} acres")
    try:
        import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
        fig, ax = plt.subplots(figsize=(12, 8))
        ax.imshow(img.astype("uint8"), extent=(e["xmin"], e["xmax"], e["ymin"], e["ymax"]))
        gpd.GeoSeries([g]).boundary.plot(ax=ax, color="red", linewidth=.7)
        prev = os.path.splitext(a.out)[0] + "_" + a.name.replace(" ", "_") + ".png"
        plt.savefig(prev, dpi=80); print("preview:", prev)
    except ImportError:
        pass
    new = gpd.GeoDataFrame({"name": [a.name], "kind": [a.kind], "source": ["traced from USGS NAIP imagery"]}, geometry=[g], crs=26915).to_crs(4326)
    if os.path.exists(a.out):
        old = gpd.read_file(a.out)
        new = gpd.GeoDataFrame(pd_concat([old[old["name"] != a.name], new]), crs=4326)
    new["geometry"] = shapely.set_precision(new.geometry.values, 1e-6)
    new.to_file(a.out, driver="GeoJSON")

def pd_concat(frames):
    import pandas as pd
    return pd.concat(frames, ignore_index=True)

if __name__ == "__main__":
    main()
