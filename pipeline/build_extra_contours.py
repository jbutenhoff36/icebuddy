#!/usr/bin/env python3
"""Add depth lines from sources beyond the MN DNR set to an existing contours.pmtiles.

    python pipeline/build_extra_contours.py --contours public/data/mn/contours.pmtiles \
        --depth-lakes public/data/mn/depth_lakes.json --outlines data/mn/lake_outlines.geojsonl.gz \
        --superior pipeline/extra/superior_contours.geojson.gz --ontario pipeline/extra/ontario_bathy_lines.geojson.gz \
        --out pipeline/dist/mn

Inputs come from pipeline/tools/fetch_extra_depth.py. DNR lines win: where a lake already has a DNR chart,
other sources' lines inside it are dropped.
  Superior  NOAA NCEI Great Lakes bathymetry (US Government work, credit NOAA NCEI), clipped to MN's part of the lake.
  Ontario   Ontario MNRF Bathymetry Line, Open Government Licence - Ontario. Kept only within 2 km of an app lake
            (border lakes such as Rainy, Lac la Croix, Saganaga, Basswood), DEPTH in meters.
Writes contours.pmtiles and depth_lakes.json (survey year, or null) to --out, plus extra_report.md.
Undo: copy the previous contours.pmtiles and depth_lakes.json back (git revert).
"""
import argparse, gzip, json, os, sys
from multiprocessing import Pool
import geopandas as gpd, pandas as pd, shapely
from shapely import STRtree, box
sys.path.insert(0, os.path.dirname(__file__))
import build_contours as bc
from pmtiles.reader import Reader, MmapSource, all_tiles
from pmtiles.writer import write
from pmtiles.tile import zxy_to_tileid, TileType, Compression
import mapbox_vector_tile


# Lakes whose DNR chart covers only part of the lake, said plainly in the lake panel.
NOTES = {"mn:69069400": "a DNR survey of Black Bay only"}      # Rainy Lake: the DNR never charted the main lake


def gz(path):
    """GDAL path for a plain or gzipped GeoJSON / GeoJSON-lines file."""
    p = os.path.abspath(path)
    if p.endswith(".geojsonl.gz"):
        return "GeoJSONSeq:/vsigzip/" + p
    return ("/vsigzip/" + p) if p.endswith(".gz") else p


def year_of(v):
    s = str(v or "")
    try:
        if s.isdigit() and len(s) >= 12:                       # esri date in ms
            import datetime; return datetime.datetime.utcfromtimestamp(int(s) / 1000).year
    except Exception:
        pass
    return bc.year_of(s)


def main():
    ap = argparse.ArgumentParser()
    for k in ("contours", "depth_lakes", "outlines", "out"): ap.add_argument("--" + k.replace("_", "-"), required=True)
    ap.add_argument("--superior"); ap.add_argument("--ontario")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    rep = ["# Extra depth lines", ""]

    lakes = gpd.read_file(gz(a.outlines))[["id", "name", "acres", "geometry"]]
    lakes = lakes.set_crs(4326, allow_override=True).to_crs(3857)
    charted = json.load(open(a.depth_lakes))
    dnr_charted = set(charted)
    parts = []
    if a.superior:
        s = gpd.read_file(gz(a.superior)).set_crs(4326, allow_override=True).to_crs(3857)
        sup = lakes[lakes.id == "mn:16000100"].geometry.iloc[0]
        s["geometry"] = s.geometry.intersection(sup)
        s = s[~s.geometry.is_empty & (s.ft > 0)]
        s["lake"] = "mn:16000100"; s["src"] = "noaa"; s["year"] = None
        parts.append(s[["lake", "ft", "src", "year", "geometry"]])
        rep.append(f"- Lake Superior (NOAA NCEI): {len(s):,} lines, {', '.join(str(int(v)) for v in sorted(s.ft.unique()))} ft")
    if a.ontario:
        o = gpd.read_file(gz(a.ontario)).set_crs(4326, allow_override=True).to_crs(3857)
        o = o[o.geometry.notna() & o.DEPTH.notna()]
        o["ft"] = (o.DEPTH.astype(float).abs() / 0.3048).round().astype(int)
        o = o[o.ft > 0]
        # Lines in an app lake or within 2 km of one (its Canadian side) join that lake; lines in Ontario water
        # up to 10 km from a border lake still draw (Rainy's and Namakan's Canadian bays), unlinked to a lake.
        big = lakes[lakes.acres >= 100]
        def nearest(buf):
            n = big.copy(); n["geometry"] = n.geometry.buffer(buf)
            j = gpd.sjoin(o, n[["id", "acres", "geometry"]], predicate="intersects", how="inner")
            return j.sort_values("acres", ascending=False).loc[lambda d: ~d.index.duplicated()]["id"]
        near2, near10 = nearest(2000), nearest(10000)
        o = o.loc[near10.index]
        o["lake"] = near2.reindex(o.index)
        o.loc[o.lake.isna(), "lake"] = "on:" + o.loc[o.lake.isna(), "OGF_ID"].astype("Int64").astype(str)
        o["src"] = "on"; o["year"] = o.get("SURVEY_DATE", pd.Series(index=o.index)).map(year_of)
        parts.append(o[["lake", "ft", "src", "year", "geometry"]])
        rep.append(f"- Ontario lines in Canadian water near border lakes, not linked to one lake: {o.lake.str.startswith('on:').sum():,}")
        for lid, g in o[o.lake.str.startswith("mn:")].groupby("lake"):
            nm = lakes.loc[lakes.id == lid, "name"].iloc[0]
            rep.append(f"- Ontario lines by {nm} ({lid}): {len(g):,}, {g.ft.min()}..{g.ft.max()} ft, surveys {sorted({int(y) for y in g.year if pd.notna(y) and y})}")
    if not parts:
        sys.exit("nothing to add")
    df = gpd.GeoDataFrame(pd.concat(parts, ignore_index=True), crs=3857).explode(index_parts=False)
    df = df[df.geometry.geom_type.isin(["LineString", "MultiLineString"])]
    props = [{"lake": r.lake, "ft": int(r.ft), "major": int(r.ft % 10 == 0)} for r in df.itertuples()]

    new = {}
    for z in range(bc.ZMIN, bc.ZMAX + 1):
        tol = 2 * bc.WEB / 2 ** z / bc.EXTENT
        geoms = shapely.simplify(df.geometry.values, tol, preserve_topology=False)
        size = 2 * bc.WEB / 2 ** z; mb = df.total_bounds
        x0, x1 = int((mb[0] + bc.WEB) // size), int((mb[2] + bc.WEB) // size)
        y0, y1 = int((bc.WEB - mb[3]) // size), int((bc.WEB - mb[1]) // size)
        tree = STRtree(geoms)
        jobs = [(z, x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1) if len(tree.query(box(*bc.tile_bounds(z, x, y))))]
        with Pool(initializer=bc._init, initargs=(geoms, props)) as pool:
            for r in pool.imap_unordered(bc._tile, jobs, chunksize=8):
                if r: new[(r[0], r[1], r[2])] = r[3]
    rep.append(f"- new tiles: {len(new):,}")

    src = Reader(MmapSource(open(a.contours, "rb")))
    header, meta = src.header(), src.metadata()
    tiles, merged = {}, 0
    for (z, x, y), data in all_tiles(src.get_bytes):
        tiles[(z, x, y)] = data
    for k, data in new.items():
        if k in tiles:
            a_ = mapbox_vector_tile.decode(gzip.decompress(tiles[k]))["contours"]["features"]
            b_ = mapbox_vector_tile.decode(gzip.decompress(data))["contours"]["features"]
            feats = [{"geometry": f["geometry"], "properties": f["properties"]} for f in a_ + b_]
            tiles[k] = gzip.compress(mapbox_vector_tile.encode([{"name": "contours", "features": feats}],
                                                               default_options={"extents": bc.EXTENT}), 9); merged += 1
        else:
            tiles[k] = data
    rep.append(f"- merged into existing tiles: {merged:,}")
    b = df.to_crs(4326).total_bounds
    mn = [min(header["min_lon_e7"], int(b[0] * 1e7)), min(header["min_lat_e7"], int(b[1] * 1e7)),
          max(header["max_lon_e7"], int(b[2] * 1e7)), max(header["max_lat_e7"], int(b[3] * 1e7))]
    out_t = os.path.join(a.out, "contours.pmtiles")
    with write(out_t) as w:
        for k in sorted(tiles, key=lambda k: zxy_to_tileid(*k)):
            w.write_tile(zxy_to_tileid(*k), tiles[k])
        w.finalize({"tile_type": TileType.MVT, "tile_compression": Compression.GZIP, "min_zoom": bc.ZMIN, "max_zoom": bc.ZMAX,
                    "min_lon_e7": mn[0], "min_lat_e7": mn[1], "max_lon_e7": mn[2], "max_lat_e7": mn[3],
                    "center_zoom": bc.ZMIN, "center_lon_e7": (mn[0] + mn[2]) // 2, "center_lat_e7": (mn[1] + mn[3]) // 2},
                   dict(meta, attribution="Depth contours: Minnesota DNR, Ontario MNR, NOAA NCEI"))
    # The lake panel reads a string as "Depth chart from <string>." Numbers and null stay DNR survey years.
    for lid, g in df.groupby("lake"):
        if lid.startswith("mn:") and lid not in charted:
            charted[lid] = "NOAA lake-bottom data" if (g.src == "noaa").all() else "Ontario surveys of the Canadian side"
    charted.update({k: v for k, v in NOTES.items() if k in charted})
    with open(os.path.join(a.out, "depth_lakes.json"), "w") as f:
        json.dump(dict(sorted(charted.items())), f, separators=(",", ":"))
    rep.append(f"- lakes with a chart: {len(dnr_charted):,} -> {len(charted):,}")
    rep.append(f"- contours.pmtiles: {os.path.getsize(a.contours)/1e6:.1f} MB -> {os.path.getsize(out_t)/1e6:.1f} MB")
    open(os.path.join(a.out, "extra_report.md"), "w").write("\n".join(rep) + "\n")
    print("\n".join(rep))


if __name__ == "__main__":
    main()
