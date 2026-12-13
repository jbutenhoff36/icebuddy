#!/usr/bin/env python3
"""List DNR basins that may hold no open water today, with imagery contact sheets to check by eye.

    python tools/review_basins.py SOURCE dist/mn/lake_outlines.geojsonl --out review/
    python tools/review_basins.py SOURCE OUTLINES --any-source --bbox -96.6 47.4 -94.0 48.9 --out review/

With --any-source, suspects are every unnamed basin not in LakeFinder whatever it was drawn from
(PWI wetland maps and DNR 24k polygons leave many drained basins in farm fields, e.g. around Red
Lake); --named adds named ones too. --bbox limits the search to lon/lat bounds.

Suspects are basins that are unnamed, still drawn from 1970s USGS topo maps (delineat_1 = ORIG DLG)
and not in LakeFinder. For each one it samples USGS NAIP imagery inside the outline and keeps those
where under 10% of pixels are water-dark. Many green-algae prairie lakes look bright too, so this
is only a short list: look at the sheets and add the confirmed dry ones to regions/mn_not_water.json.
"""
import argparse, io, json, os, urllib.request, concurrent.futures as cf
import numpy as np, geopandas as gpd, pyogrio
from PIL import Image
from rasterio import features
from rasterio.transform import from_bounds

EXP = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export"

def fetch(x0, y0, x1, y1, w, h, fmt="png32"):
    u = f"{EXP}?bbox={x0},{y0},{x1},{y1}&bboxSR=26915&imageSR=26915&size={w},{h}&format={fmt}&f=image"
    for _ in range(3):
        try:
            return Image.open(io.BytesIO(urllib.request.urlopen(u, timeout=60).read())).convert("RGB")
        except Exception:
            pass

def dark_share(geom):
    x0, y0, x1, y1 = geom.buffer(30).bounds
    w, h = max(16, int((x1 - x0) / 3)), max(16, int((y1 - y0) / 3))
    k = min(1, 800 / max(w, h)); w, h = int(w * k), int(h * k)
    im = fetch(x0, y0, x1, y1, w, h)
    if im is None:
        return None
    a = np.asarray(im).astype(float)
    m = features.rasterize([(geom, 1)], out_shape=a.shape[:2], transform=from_bounds(x0, y0, x1, y1, a.shape[1], a.shape[0])).astype(bool)
    br = a[m].mean(1)
    return float((br < 75).mean()), float((br < 90).mean())

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("source"); ap.add_argument("outlines"); ap.add_argument("--out", default="review")
    ap.add_argument("--any-source", action="store_true"); ap.add_argument("--named", action="store_true")
    ap.add_argument("--bbox", type=float, nargs=4, metavar=("W", "S", "E", "N"))
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
    df = pyogrio.read_dataframe(a.source, read_geometry=False, columns=["dowlknum", "unique_id", "pw_basin_n", "delineat_1", "in_lakefin"])
    un = df.pw_basin_n.fillna("Unnamed").str.startswith("Unnamed")
    pick = (un | a.named) & (df.in_lakefin != "Y") & (a.any_source | (df.delineat_1 == "ORIG DLG"))
    sus = set("mn:" + df[pick].dowlknum.dropna())
    sus |= set("mn:u" + df[pick].unique_id.astype(str).str.replace(r"\.0$", "", regex=True).str.lstrip("0"))
    fs = [json.loads(l) for l in open(a.outlines)]
    g = gpd.GeoDataFrame.from_features(fs, crs=4326); g["id"] = [f["properties"]["id"] for f in fs]
    if a.bbox:
        g = g.cx[a.bbox[0]:a.bbox[2], a.bbox[1]:a.bbox[3]]
    g = g[g.id.isin(sus)].to_crs(26915)
    with cf.ThreadPoolExecutor(12) as ex:
        shares = list(ex.map(dark_share, g.geometry))
    g["d75"], g["d90"] = [s[0] if s else 1 for s in shares], [s[1] if s else 1 for s in shares]
    short = g[(g.d90 < 0.10) & (g.d75 < 0.04)].sort_values("id")
    print(f"{len(g)} suspects, {len(short)} look dry")
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
    for p in range(0, len(short), 20):
        part = short.iloc[p:p + 20]
        fig, axs = plt.subplots(4, 5, figsize=(16, 13)); axs = axs.reshape(-1)
        for ax, r in zip(axs, part.itertuples()):
            x0, y0, x1, y1 = r.geometry.buffer(250).bounds; s = max(x1 - x0, y1 - y0); cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            im = fetch(cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2, 400, 400, "jpg")
            if im is not None:
                ax.imshow(im, extent=(cx - s / 2, cx + s / 2, cy - s / 2, cy + s / 2))
            gpd.GeoSeries([r.geometry]).boundary.plot(ax=ax, color="yellow", linewidth=1)
            ax.set_title(f"{r.id} {r.acres:.0f} ac", fontsize=9)
        for ax in axs: ax.set_axis_off()
        plt.tight_layout(); plt.savefig(os.path.join(a.out, f"sheet{p // 20}.png"), dpi=60); plt.close()
    short[["id", "name", "acres", "d75", "d90"]].to_csv(os.path.join(a.out, "dry_candidates.csv"), index=False)
    g.drop(columns="geometry").to_csv(os.path.join(a.out, "all_suspects.csv"), index=False)

if __name__ == "__main__":
    main()
