# FAA NASR airspace source

This folder holds the raw FAA airspace data that `public/airspace/*.json` is built from. Everything here except this README is gitignored: it is ~425 MB unpacked, and the FAA replaces it every 28 days.

## Updating

```bash
npm run update:data          # everything the app bundles, airspace included
npm run fetch:nasr           # just download the cycle in effect today
npm run build:airspace       # just rebuild public/airspace from what's here
```

`fetch:nasr` works out the current AIRAC cycle itself. Pass `-- --cycle=YYYY-MM-DD` to choose a different one (the FAA posts the next cycle about a week early), or `-- --force` to download again. It downloads two files from the cycle's page at <https://www.faa.gov/air_traffic/flight_info/aeronav/aero_data/NASR_Subscription/>:

| File | Size | Used for |
|---|---|---|
| `class_airspace_shape_files.zip` | ~150 MB | `Shape_Files/Class_Airspace.{shp,dbf,shx,prj}`, the Class B/C/D/E boundaries |
| `<DD>_<Mon>_<YYYY>_CLS_ARSP_CSV.zip` | ~0.4 MB | `CLS_ARSP.csv`, read only for the cycle's effective date |

Both downloads finish before the previous cycle is deleted, so a failed download leaves the old data in place. `CYCLE` records which cycle is unpacked here.

Class B, C and D output (~2.6 MB) is committed. Class E (~15 MB) is gitignored and built locally. The map shows a missing Class E file as "not built" instead of an error.

## Encoded format (`aetherius-airspace/1`)

`build-airspace.mjs` doesn't commit raw polygons. The FAA's circles are exact arcs sampled at 1 mrad steps, so the script recovers each arc's centre, radius and sweep instead of storing thousands of points. The app turns them back into polygons with `src/lib/airspace/expand.js`. The build runs that same file to check its output against the source vertices.

Each `class-<x>.json` is `{format, cycle, class, features: [...]}`. Each feature is:

```jsonc
{
  "p": { "IDENT": …, "NAME": …, "CLASS": …, "LOCAL_TYPE": …,
         "UPPER_VAL": …, "UPPER_CODE": …, "LOWER_VAL": …, "LOWER_CODE": …,
         "WKHR_CODE": …, "EXCLUSION": … },   // null where the FAA has <Null> or -9998
  "m": 0,                                     // 1 = MultiPolygon, 0 = Polygon
  "g": [ [ ring, … ], … ]                     // polygons → rings
}
```

A ring is a start position plus primitives. Each primitive adds points after the current position and never repeats its own start point:

```
{ "s": [lon, lat], "d": [
    ["a", centreLon, centreLat, radiusMetres, startBearingDeg, sweepDeg],   // geodesic arc, + = clockwise
    ["l", lon, lat],                                                       // straight segment to a point
    ["p", lon, lat, lon, lat, …]                                           // polyline (Douglas-Peucker, 0.25 m)
] }
```

Arcs are accepted only if every source vertex lies within 0.5 m of them. `index.json` lists each class's file, feature count, size and worst deviation.
