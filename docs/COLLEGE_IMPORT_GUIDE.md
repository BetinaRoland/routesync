# College data import: run order

Shortcut: from `tools`, run `.\load_all.ps1` (preview only) and then `.\load_all.ps1 -Approve -SkipGeocode` to run every step below in order. The steps are listed so you can run or check them one at a time.

Everything runs on your own computer. Nothing is written to Firebase until you pass `--write`, and nothing becomes active until you pass `--activate --approve-eligible`.

1. Put the college files `students.csv` and `buses.csv` in `data/private/` (git-ignored, never committed).
2. `python3 tools/prepare_college_data.py` builds `data/import_ready/` (buses, routes, route stops, boarding points, roster, mappings, review reports).
3. `cd tools && npm install` (once), then `node geocode_boarding_points.js geocode` (OpenStreetMap, about 1 lookup per second, resumable; try `--limit 5` first).
4. `node geocode_boarding_points.js roads` calculates road distance with OSRM, derives stop order and route geometry. `report` prints the summary. Review `data/import_ready/geo/*.csv` (`needs_review`, `route_validation.csv`).
   - The college files contain no stop order. The order is **derived**: farthest road distance from the college first. It is labelled `derived_road_distance_to_college_farthest_first` and should be checked by the Route Admin.
   - A coordinate is **derived** from map data. It is not a college confirmation and not an administrative approval.
5. `node import_college_data.js` is the dry run: validation, comparison with Firebase (read only) and a full preview. Use `--offline` to skip reading Firebase.
6. `node import_college_data.js --write` writes the records **inactive**, then verifies them. If it stops, run it again; it resumes the same run and skips what it already wrote. Existing records are never overwritten (`--update` merges only importer-owned fields).
7. Fill `data/import_ready/bus_driver_assignments_TO_FILL.csv` (driver name, phone, permitted region ids). `node import_college_data.js --drivers` lists conflicts; add `--write` to apply the valid ones. Existing drivers (such as Bello Kyo) are never changed unless they appear in this file.
8. `node import_college_data.js --activate --approve-eligible` activates boarding points, routes and buses that pass every check. Everything else stays inactive and is listed.
9. `node import_college_data.js --allocations activate` previews allocations; add `--write` to create them. A bus whose proposed students exceed its capacity gets none, and the whole group is reported.
10. After students register: `node import_college_data.js --link-riders --write`.

Credentials for steps that touch Firebase: `GOOGLE_APPLICATION_CREDENTIALS` and `DATABASE_URL`. Run `node --test test/*.test.js` in `tools/` to run the importer tests (they use an in-memory stand-in for Firebase).
