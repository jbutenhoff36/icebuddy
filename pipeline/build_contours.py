#!/usr/bin/env python3
"""IceBuddy depth charts: DNR lake contour lines in, one optional map layer out.

    python build_contours.py SOURCE --lakes ../public/data/mn/lake_index.json --out dist/mn

SOURCE is the Minnesota DNR "Lake Bathymetric Outlines, Contours, and DEM" download
(water_lake_bathymetry.zip, or the .gdb folder inside it). Get it from gis.data.mn.gov,
item c4bbf4b8e45a48afba2d73f24089c187 ("Download" on that page). Only the contour and
map-date layers are read; the 1 GB elevation raster in the same zip is skipped.

Output:
  contours.pmtiles   vector tiles, layer "contours": lake (app lake id), ft (depth in feet, positive),
                     major (1 on every 10 ft line, for labels and a heavier line). z10 to z13;
                     MapLibre stretches z13 for closer zooms.
  depth_lakes.json   {lake id: survey year} for every lake that has a chart, so the lake panel can say so.
  contours_report.md counts and sizes.

Licence: MN DNR General Data and Software License. Derivative works are allowed with credit to
the DNR, and the data is "for reference only" and not for navigation. The app says both.
"""
import argparse, gzip, json, os, re, time
from multiprocessing import Pool

import pyogrio
import shapely
from shapely import STRtree, box

WEB = 20037508.342789244
EXTENT, BUFFER = 4096, 32
ZMIN, ZMAX = 10, 13


def gdb_path(src):
    p = os.path.abspath(src)
    if p.lower().endswith(".zip"):
        import zipfile
        names = zipfile.ZipFile(p).namelist()
        gdb = next(n for n in names if n.lower().endswith(".gdb/"))
        return "/vsizip/" + p + "/" + gdb.rstrip("/")
    return p


def year_of(s):
    m = re.findall(r"(19\d\d|20\d\d)", str(s or ""))
    return int(m[-1]) if m else None


def tile_bounds(z, x, y):
    size = 2 * WEB / 2 ** z
    minx = -WEB + x * size
    maxy = WEB - y * size
    return minx, maxy - size, minx + size, maxy


_G = {}
def _init(geoms, props):
    _G["geoms"], _G["props"], _G["tree"] = geoms, props, STRtree(geoms)

def _tile(args):
    import mapbox_vector_tile
    z, x, y = args
    minx, miny, maxx, maxy = tile_bounds(z, x, y)
    pad = (maxx - minx) * BUFFER / EXTENT
    clip = (minx - pad, miny - pad, maxx + pad, maxy + pad)
    k = EXTENT / (maxx - minx)
    feats = []
    for i in _G["tree"].query(box(*clip), predicate="intersects"):
        g = shapely.clip_by_rect(_G["geoms"][i], *clip)
        if g.is_empty:
            continue
        g = shapely.transform(g, lambda c: (c - (minx, miny)) * k)
        g = shapely.set_precision(g, 1.0)
        if g.is_empty or g.length < 2:
            continue
        feats.append({"geometry": g.wkt, "properties": _G["props"][i]})
    if not feats:
        return None
    data = mapbox_vector_tile.encode([{"name": "contours", "features": feats}],
                                     default_options={"extents": EXTENT})
    return z, x, y, gzip.compress(data, 9)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source")
    ap.add_argument("--lakes", required=True, help="lake_index.json from build_lakes.py")
    ap.add_argument("--out", required=True)
    ap.add_argument("--region", default="mn")
    ap.add_argument("--workers", type=int, default=os.cpu_count())
    a = ap.parse_args()
    t0 = time.time()
    os.makedirs(a.out, exist_ok=True)
    src = gdb_path(a.source)

    index = json.load(open(a.lakes))
    known = {r[0] for r in index["lakes"]}

    def lake_id(dow):
        dow = str(dow or "").strip()
        if not dow:
            return None
        for cand in (dow, dow[:6] + "00"):          # bays like Minnetonka's 27013301 belong to 27013300
            lid = f"{a.region}:{cand}"
            if lid in known:
                return lid
        return None

    df = pyogrio.read_dataframe(src, layer="lake_bathymetric_contours", columns=["abs_depth", "DOWLKNUM"])
    n_all = len(df)
    df = df[df.abs_depth > 0]                      # 0 ft is the shoreline, which the lake layer already draws
    df["lake"] = df.DOWLKNUM.map(lake_id)
    missing = sorted(df[df.lake.isna()].DOWLKNUM.unique())
    # Keep charts whose lake number the app doesn't know (retired or renumbered basins): the lines still draw.
    df.loc[df.lake.isna(), "lake"] = a.region + ":" + df.DOWLKNUM.str.strip()
    df = df.to_crs(3857)
    print(f"{n_all:,} contour lines, {len(df):,} kept on {df.lake.nunique():,} lakes")

    dates = pyogrio.read_dataframe(src, layer="lake_bathymetry_mapdates", read_geometry=False)
    surveyed = {}
    for r in dates.itertuples():
        lid, y = lake_id(r.DOWLKNUM) or f"{a.region}:{str(r.DOWLKNUM).strip()}", year_of(r.FLDW_END)
        if lid and y:
            surveyed[lid] = max(surveyed.get(lid, 0), y)
    charted = {lid: surveyed.get(lid) for lid in sorted(df.lake.unique())}

    from pmtiles.tile import zxy_to_tileid, TileType, Compression
    from pmtiles.writer import write
    props = [{"lake": r.lake, "ft": int(r.abs_depth), "major": int(r.abs_depth % 10 == 0)}
             for r in df.itertuples()]
    b = df.to_crs(4326).total_bounds
    results = []
    for z in range(ZMIN, ZMAX + 1):
        tol = 2 * WEB / 2 ** z / EXTENT
        geoms = shapely.simplify(df.geometry.values, tol, preserve_topology=False)
        size = 2 * WEB / 2 ** z
        mb = df.total_bounds
        x0, x1 = int((mb[0] + WEB) // size), int((mb[2] + WEB) // size)
        y0, y1 = int((WEB - mb[3]) // size), int((WEB - mb[1]) // size)
        # Only tiles that touch a line: test each candidate tile's box against the lines.
        tree = STRtree(geoms)
        jobs = [(z, x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)
                if len(tree.query(box(*tile_bounds(z, x, y))))]
        t = time.time()
        with Pool(a.workers, initializer=_init, initargs=(geoms, props)) as pool:
            got = [r for r in pool.imap_unordered(_tile, jobs, chunksize=8) if r]
        results += got
        print(f"  z{z}: {len(got):,} tiles, {sum(len(r[3]) for r in got) / 1e6:.1f} MB ({time.time() - t:.0f}s)")
    results.sort(key=lambda r: zxy_to_tileid(r[0], r[1], r[2]))
    out_tiles = os.path.join(a.out, "contours.pmtiles")
    with write(out_tiles) as w:
        for z, x, y, data in results:
            w.write_tile(zxy_to_tileid(z, x, y), data)
        w.finalize({
            "tile_type": TileType.MVT, "tile_compression": Compression.GZIP,
            "min_zoom": ZMIN, "max_zoom": ZMAX,
            "min_lon_e7": int(b[0] * 1e7), "min_lat_e7": int(b[1] * 1e7),
            "max_lon_e7": int(b[2] * 1e7), "max_lat_e7": int(b[3] * 1e7),
            "center_zoom": ZMIN, "center_lon_e7": int((b[0] + b[2]) / 2 * 1e7),
            "center_lat_e7": int((b[1] + b[3]) / 2 * 1e7),
        }, {
            "name": "IceBuddy depth charts", "attribution": "Depth contours: Minnesota DNR",
            "vector_layers": [{"id": "contours", "fields": {"lake": "String", "ft": "Number", "major": "Number"},
                               "minzoom": ZMIN, "maxzoom": ZMAX}],
        })
    with open(os.path.join(a.out, "depth_lakes.json"), "w") as f:
        json.dump(charted, f, separators=(",", ":"))
    mb_ = lambda p: f"{os.path.getsize(os.path.join(a.out, p)) / 1e6:.1f} MB"
    with open(os.path.join(a.out, "contours_report.md"), "w") as f:
        f.write("\n".join([
            "# Depth chart build", "",
            f"- Source: MN DNR Lake Bathymetric Contours ({n_all:,} lines)",
            f"- Lakes with a chart: {len(charted):,}",
            f"- Lines kept: {len(df):,}; zooms {ZMIN} to {ZMAX}; {len(results):,} tiles",
            f"- DNR lake numbers with no matching app lake (drawn, not linked): {len(missing)}"
            + (f" ({', '.join(missing[:40])}{' ...' if len(missing) > 40 else ''})" if missing else ""),
            f"- contours.pmtiles: {mb_('contours.pmtiles')}; depth_lakes.json: {mb_('depth_lakes.json')}",
            f"- Build time: {time.time() - t0:.0f}s", ""]))
    print(open(os.path.join(a.out, "contours_report.md")).read())


if __name__ == "__main__":
    main()
