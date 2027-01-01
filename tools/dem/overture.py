#!/usr/bin/env python3
"""OpenStreetMap lifts and pistes around the "Real Resorts", read from Overture Maps (S3, range requests: a few MB), in
the shape of an Overpass answer, for tools/dem/domains.mjs.
    pip install pyarrow requests shapely
    python3 tools/dem/overture.py 2026-12-16.0 osm.json      (a release of https://docs.overturemaps.org/release/)
Data (c) OpenStreetMap contributors, ODbL."""
import concurrent.futures as cf
import io
import json
import math
import pathlib
import re
import sys

import pyarrow as pa
import pyarrow.parquet as pq
import requests
import shapely

BUCKET = "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/"
release, out_file = sys.argv[1:3]
src = (pathlib.Path(__file__).resolve().parents[2] / "src/config/demZones.js").read_text(encoding="utf8")
boxes = []  # south, west, north, east (the 9.6 km window + a margin)
for r in map(json.loads, re.findall(r'(\{"id":"[a-z0-9-]+","name".*\}),', src)):
    a = 0.048
    b = a / math.cos(math.radians(r["lat"]))
    boxes.append((r["lat"] - a, r["lon"] - b, r["lat"] + a, r["lon"] + b))
http = requests.Session()
http.mount("https://", requests.adapters.HTTPAdapter(pool_maxsize=16, max_retries=3))


class Remote(io.RawIOBase):
    def __init__(self, key, size):
        self.key, self.size, self.pos = key, size, 0

    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos

    def seek(self, o, whence=0):
        self.pos = o if whence == 0 else (self.pos if whence == 1 else self.size) + o
        return self.pos

    def read(self, n=-1):
        n = self.size - self.pos if n < 0 else n
        if n == 0:
            return b""
        r = http.get(BUCKET + self.key, headers={"Range": f"bytes={self.pos}-{self.pos + n - 1}"}, timeout=90)
        r.raise_for_status()
        self.pos += len(r.content)
        return r.content


def files(kind):
    r = http.get(BUCKET, params={"list-type": 2, "prefix": f"release/{release}/theme=base/type={kind}/"}, timeout=60)
    r.raise_for_status()
    return [(k, int(n)) for k, n in re.findall(r"<Key>(.*?)</Key>.*?<Size>(\d+)</Size>", r.text)]


def hits(x0, x1, y0, y1):
    return any(x1 >= w and x0 <= e and y1 >= s and y0 <= n for s, w, n, e in boxes)


def read(job):
    f = pq.ParquetFile(pa.PythonFile(Remote(*job), mode="r"))
    m, rows = f.metadata, []
    col = {m.schema.column(i).path: i for i in range(m.num_columns)}
    for g in range(m.num_row_groups):
        st = {c: m.row_group(g).column(col["bbox." + c]).statistics for c in ("xmin", "xmax", "ymin", "ymax")}
        if not hits(st["xmin"].min, st["xmax"].max, st["ymin"].min, st["ymax"].max):
            continue
        for r in f.read_row_group(g, columns=["geometry", "bbox", "names", "source_tags", "sources"]).to_pylist():
            b, tags = r["bbox"], dict(r["source_tags"] or [])
            if ("aerialway" in tags or "piste:type" in tags) and hits(b["xmin"], b["xmax"], b["ymin"], b["ymax"]):
                rows.append((r, tags))
    return rows


elements = []
with cf.ThreadPoolExecutor(8) as pool:
    for rows in pool.map(read, files("infrastructure") + files("land_use")):
        for r, tags in rows:
            g = shapely.from_wkb(r["geometry"])
            if g.geom_type not in ("LineString", "Polygon"):
                continue
            if (r["names"] or {}).get("primary"):
                tags.setdefault("name", r["names"]["primary"])
            if g.geom_type == "Polygon":
                tags["area"] = "yes"
            line = g.exterior if g.geom_type == "Polygon" else g
            elements.append({"type": "way", "id": r["sources"][0]["record_id"], "tags": tags, "geometry": [{"lon": x, "lat": y} for x, y in line.coords]})
pathlib.Path(out_file).write_text(json.dumps({"elements": elements}, ensure_ascii=False), encoding="utf8")
print(len(elements), "ways ->", out_file)
