#!/usr/bin/env python3
"""Measure how much of each lake outline shows open water on USGS NAIP near-infrared imagery.

    python tools/water_check.py SOURCE dist/mn/lake_outlines.geojsonl --out review/ [--bbox W S E N] [--all]

review_basins.py judges water by how dark the photo is. That misses dry basins in the Red River
Valley and other farm country, where black plowed soil is as dark as water, and it calls bright,
turbid lakes dry. This tool uses the NAIP Plus service's near-infrared band instead: water has
NDWI = (green - NIR) / (green + NIR) above 0, while crops, grass, brush and bare soil are below it.

By default it checks basins not in LakeFinder (the DNR fisheries lake list); --all checks every
lake. For each it writes the share of pixels inside the outline that read as water (water_share)
to water_check.csv, and draws contact sheets (natural colour on the left of each pair, water
pixels in blue on the right) of those under --max-share. Floating bog, wild rice and dense lily
pads can hide water too, so a low share is a short list: check every sheet by eye, and add only
the basins that are plainly field, meadow, bog or forest to regions/mn_not_water.json.
"""
import argparse, json, os, urllib.request, concurrent.futures as cf
import numpy as np, geopandas as gpd, pandas as pd, pyogrio
from rasterio.io import MemoryFile
from rasterio import features
from rasterio.transform import from_bounds

NAIP = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage"
RAW = "%7B%22rasterFunction%22%3A%22None%22%7D"

def fetch(x0, y0, x1, y1, w, h):
    u = (f"{NAIP}?bbox={x0},{y0},{x1},{y1}&bboxSR=26915&imageSR=26915&size={w},{h}"
         f"&format=tiff&pixelType=U8&bandIds=0,1,2,3&renderingRule={RAW}&f=image")
    for _ in range(4):
        try:
            with MemoryFile(urllib.request.urlopen(u, timeout=90).read()) as m, m.open() as d:
                return d.read().astype(np.float32)
        except Exception:
            pass

def ndwi(a):
    return (a[1] - a[3]) / (a[1] + a[3] + 1e-6)

def water_share(geom):
    x0, y0, x1, y1 = geom.buffer(20).bounds
    w, h = max(16, int((x1 - x0) / 4)), max(16, int((y1 - y0) / 4))
    k = min(1, 1000 / max(w, h)); w, h = max(8, int(w * k)), max(8, int(h * k))
    a = fetch(x0, y0, x1, y1, w, h)
    if a is None:
        return None
    m = features.rasterize([(geom, 1)], out_shape=a.shape[1:], transform=from_bounds(x0, y0, x1, y1, w, h)).astype(bool)
    if not m.any():
        return None
    nd = ndwi(a)[m]
    return float((nd > 0).mean()), float((nd > -0.05).mean())

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("source"); ap.add_argument("outlines"); ap.add_argument("--out", default="review")
    ap.add_argument("--bbox", type=float, nargs=4, metavar=("W", "S", "E", "N"))
    ap.add_argument("--all", action="store_true", help="check LakeFinder lakes too")
    ap.add_argument("--max-share", type=float, default=0.05)
    ap.add_argument("--workers", type=int, default=12)
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
    df = pyogrio.read_dataframe(a.source, read_geometry=False,
                                columns=["dowlknum", "unique_id", "pw_basin_n", "delineat_1", "in_lakefin", "wb_class"])
    df["uid"] = "mn:u" + df.unique_id.astype(str).str.replace(r"\.0$", "", regex=True).str.lstrip("0")
    df["nid"] = "mn:" + df.dowlknum.fillna("")
    info = pd.concat([df.set_index("nid"), df.set_index("uid")])
    info = info[~info.index.duplicated()][["delineat_1", "in_lakefin"]]
    fs = [json.loads(l) for l in open(a.outlines)]
    g = gpd.GeoDataFrame.from_features(fs, crs=4326); g["id"] = [f["properties"]["id"] for f in fs]
    if a.bbox:
        g = g.cx[a.bbox[0]:a.bbox[2], a.bbox[1]:a.bbox[3]]
    g = g.join(info, on="id")
    if not a.all:
        g = g[g.in_lakefin != "Y"]
    g = g.to_crs(26915)
    print(f"checking {len(g)} basins", flush=True)
    with cf.ThreadPoolExecutor(a.workers) as ex:
        res = list(ex.map(water_share, g.geometry))
    g["water_share"] = [r[0] if r else np.nan for r in res]
    g["near_water_share"] = [r[1] if r else np.nan for r in res]
    cent = g.geometry.representative_point().to_crs(4326)
    g["lon"], g["lat"] = cent.x.round(5), cent.y.round(5)
    cols = ["id", "name", "county", "kind", "acres", "delineat_1", "in_lakefin", "water_share", "near_water_share", "lon", "lat"]
    g.sort_values("water_share")[cols].to_csv(os.path.join(a.out, "water_check.csv"), index=False)
    low = g[g.water_share < a.max_share].sort_values("id")
    print(f"{int(g.water_share.isna().sum())} failed, {len(low)} under {a.max_share:.0%} water", flush=True)
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
    def sheet(p):
        part = low.iloc[p:p + 12]
        fig, axs = plt.subplots(4, 6, figsize=(18, 12.5)); axs = axs.reshape(-1)
        for j, r in enumerate(part.itertuples()):
            x0, y0, x1, y1 = r.geometry.buffer(200).bounds; s = max(x1 - x0, y1 - y0); cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            ext = (cx - s / 2, cx + s / 2, cy - s / 2, cy + s / 2)
            im = fetch(ext[0], ext[2], ext[1], ext[3], 400, 400)
            for ax, kind in ((axs[2 * j], "rgb"), (axs[2 * j + 1], "water")):
                if im is not None:
                    if kind == "rgb":
                        ax.imshow(np.clip(np.moveaxis(im[:3], 0, -1) / 255, 0, 1), extent=ext)
                    else:
                        ax.imshow(ndwi(im) > 0, extent=ext, cmap="Blues", vmin=0, vmax=1.3)
                gpd.GeoSeries([r.geometry]).boundary.plot(ax=ax, color="yellow" if kind == "rgb" else "red", linewidth=1)
            nm = (r.name or "")[:18]
            axs[2 * j].set_title(f"{r.id} {nm} {r.acres:.0f}ac", fontsize=9)
            axs[2 * j + 1].set_title(f"water {r.water_share:.0%}  {r.delineat_1}", fontsize=9)
        for ax in axs: ax.set_axis_off()
        plt.tight_layout(); plt.savefig(os.path.join(a.out, f"water_sheet{p // 12:03d}.png"), dpi=55); plt.close()
    for p in range(0, len(low), 12):
        sheet(p)

if __name__ == "__main__":
    main()
