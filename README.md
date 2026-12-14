# IceBuddy

Shared ice-thickness reports for Minnesota lakes. People drop a pin with what they measured, and the map
blends recent reports across each lake, clipped to the real DNR shoreline.

## Layout

| Path | What it is |
|---|---|
| `pipeline/` | Builds a region pack from the Minnesota DNR Hydrography Dataset: vector tiles, a search index and outlines. See `pipeline/regions/mn.json`. |
| `data/mn/lake_outlines.geojsonl.gz` | Lake outlines for the database (about 5 m detail). |
| `public/data/mn/` | What the app loads: `lakes.pmtiles` (z4 to z12), `lake_index.json` for search, `borders.json`. |
| `scripts/load-lakes.mjs` | Sends the outlines to the `load-lakes` Supabase function. |
| `.github/workflows/load-lakes.yml` | Runs that loader on every change to the outlines on `main`, or by hand from the Actions tab. |

## Database (Supabase)

Project `icebuddy`, region us-east-2 (Ohio).

- `lakes`: one row per lake, keyed `mn:<DNR lake number>`.
- `readings`: each person's reported thickness at a point.
  - A trigger rejects any point that is not inside its lake's outline.
  - Row-level security means you can only add, change or delete your own readings.
- `lake_stats`: per-lake average over the last 30 days, weighted toward newer reports.

The loader proves it is this repository's workflow with a GitHub OIDC token, so the repo holds no database secrets.

## Rebuilding the lake data

```
pip install -r pipeline/requirements.txt
python pipeline/build_lakes.py SOURCE.zip --region pipeline/regions/mn.json --out pipeline/dist/mn
```

The source is the DNR Hydrography Dataset, layer "Dnr Hydro Features All", on https://gis.data.mn.gov/ (item
d26eb1d402e84c4db9a302d29f4fc1c9). Copy `lakes.pmtiles` and `lake_index.json` into `public/data/mn/`, and gzip
`lake_outlines.geojsonl` into `data/mn/`.

Lake outlines: Minnesota DNR, DNR Hydrography Dataset.

## Rebuilding the depth charts

```
python pipeline/build_contours.py water_lake_bathymetry.zip --lakes public/data/mn/lake_index.json --out pipeline/dist/mn
```

The source is the DNR "Lake Bathymetric Outlines, Contours, and DEM" download on https://gis.data.mn.gov/ (item
c4bbf4b8e45a48afba2d73f24089c187, about 1.2 GB because it includes a depth raster that the build skips). Copy
`contours.pmtiles` and `depth_lakes.json` into `public/data/mn/`. Depth contours: Minnesota DNR, under the DNR General
Data and Software License (credit required, reference only, not for navigation).

### More depth lines (border lakes and Lake Superior)

```
python pipeline/tools/fetch_extra_depth.py pipeline/extra        # needs GDAL command-line tools
python pipeline/build_extra_contours.py --contours public/data/mn/contours.pmtiles \
  --depth-lakes public/data/mn/depth_lakes.json --outlines data/mn/lake_outlines.geojsonl.gz \
  --superior pipeline/extra/superior_contours.geojson.gz --ontario pipeline/extra/ontario_bathy_lines.geojson.gz \
  --out pipeline/dist/mn
```

Run it after `build_contours.py` and copy both outputs into `public/data/mn/`. It adds Ontario MNRF bathymetry lines
(Open Government Licence – Ontario) on the Canadian side of border lakes, and Lake Superior lines contoured from the
NOAA NCEI Great Lakes bathymetry grid. `pipeline/extra/` is not kept in the repo (the Ontario download is about 50 MB).

What is still missing: the main part of Rainy Lake (the DNR charted only Black Bay), Lake of the Woods, Red Lake and
about 12,700 smaller lakes have no free digital chart. Canadian Hydrographic Service NONNA data may cover Lake of the
Woods and Rainy Lake, but it needs an account and has its own licence.

## The app

A plain JavaScript web app built with Vite. It uses MapLibre GL for the map, PMTiles for lakes and Supabase for sign-in and readings, and it can be installed to a phone's home screen as a PWA.

```
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/
```

- **Map.** Lake averages show when zoomed out, blended readings clipped to each shoreline in the middle zooms, and individual pins when zoomed in.
- **Sign-in.** Email link through Supabase Auth. Anyone can view reports; signing in is needed to add one.
- **Reporting.** "Here, at my GPS spot" uses the phone's GPS. It refuses a fix worse than 75 m, and the database checks the point is on the lake. "Tap on map" works the same way from a tap.
- **Satellite.** USGS National Map imagery (public domain, no key).
- **Ice forecast.** Stefan's rule, fed by the National Weather Service 7-day forecast for the lake.

`.env` holds the Supabase URL and publishable key. Both are meant to be public, and row-level security decides what they can do.

## Android and iPhone apps

The same code also ships as store apps through Capacitor (`android/`, `ios/`). Most changes reach the apps
without a store release. See [docs/mobile-apps.md](docs/mobile-apps.md).

## Hosting

Render static site, set up from `render.yaml`. It builds with `npm ci && npm run build` and publishes `dist/`,
and every push to `main` redeploys it. Address: https://icebuddy.onrender.com (Render adds a suffix if that
name is taken).

## License

Copyright © 2026 IceBuddy. All rights reserved. The code is public so people can see how it works, but it is
not open source: you may not copy, redistribute or run it as your own service without written permission.
Lake data is derived from the Minnesota DNR Hydrography Dataset, used under the
[MN DNR General Data and Software License Agreement](https://www.dnr.state.mn.us/sitetools/data_software_license.html)
(derivative works allowed with DNR credit; the dataset as a whole may not be resold or redistributed). Imagery is
USDA/USGS The National Map orthoimagery and weather is from the NWS (both public domain). Open-source packages and
fonts keep their own licenses: see `public/credits.html` and `public/licenses.txt` (regenerate with
`npm run licenses` after changing dependencies).
