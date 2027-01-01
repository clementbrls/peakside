#!/usr/bin/env python3
"""Offline build of the REAL lakes and dams around the "Real Resorts" -> src/config/lakes.js (generated, committed).

  pip install pyarrow shapely
  python3 tools/dem/lakes.py [overture release, default 2026-12-16.0] [--cache raw.json]

Source: Overture Maps (theme base, types water + infrastructure), i.e. OpenStreetMap, ODbL. The output is GEOGRAPHIC
(latitude / longitude) and covers MARGIN_KM around the centre of each resort of src/config/demZones.js: the game projects it
into the resort's window (src/world/lakes.js), so moving a window by a few km needs no re-run. Re-run for a new resort.
"""
import json, math, os, re, sys
import shapely
from shapely.geometry import shape, LineString
from shapely.ops import linemerge

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
MARGIN_KM = 9.0       # half side of the covered square (the window is 4.8)
MIN_AREA = 2500       # m2: smaller ponds would be a couple of cells at the game's scale
MIN_HOLE = 1500       # m2: islands kept
TOL = 4               # m, outline simplification
DAM_NEAR = 14         # m: the shore this close to a mapped dam IS the dam
DAM_MIN = 35          # m, shorter ones are water intakes
CLASSES = {'water', 'pond', 'lake', 'reservoir', 'basin', 'lagoon', 'water_storage'}
# full-supply level (real m) of reservoirs that the DEM caught half empty (operators' figures); others: OSM `ele`, else
# measured on the DEM by the game
LEVELS = {'Lac du Chevril': 1790, 'Lac de la Sassière': 2460, 'Lac de Cleuson': 2186}

args = sys.argv[1:]
cache = None
if '--cache' in args:
    i = args.index('--cache'); cache = args[i + 1]; del args[i:i + 2]
release = args[0] if args else '2026-12-16.0'


def m_per_deg(lat):
    p = math.radians(lat)
    return 111132.92 - 559.82 * math.cos(2 * p) + 1.175 * math.cos(4 * p), 111412.84 * math.cos(p) - 93.5 * math.cos(3 * p)


src = open(os.path.join(ROOT, 'src/config/demZones.js'), encoding='utf-8').read()
resorts = [json.loads(s) for s in re.findall(r'^\s*(\{.*\}),\s*$', src.split('export const DEM_RESORTS')[1], re.M)]
boxes = []
for r in resorts:
    a, b = m_per_deg(r['lat'])
    dy, dx = MARGIN_KM * 1000 / a, MARGIN_KM * 1000 / b
    boxes.append((r['lon'] - dx, r['lat'] - dy, r['lon'] + dx, r['lat'] + dy))


def fetch():
    import pyarrow.dataset as ds, pyarrow.fs as pf, pyarrow.compute as pc
    fs = pf.S3FileSystem(anonymous=True, region='us-west-2')
    out = []
    for typ in ('water', 'infrastructure'):
        d = ds.dataset(f'overturemaps-us-west-2/release/{release}/theme=base/type={typ}/', filesystem=fs, format='parquet')
        f = None
        for x0, y0, x1, y1 in boxes:
            g = (pc.field('bbox', 'xmin') < x1) & (pc.field('bbox', 'xmax') > x0) & (pc.field('bbox', 'ymin') < y1) & (pc.field('bbox', 'ymax') > y0)
            f = g if f is None else f | g
        f = f & pc.field('class').isin(['dam'] if typ == 'infrastructure' else sorted(CLASSES))
        for r in d.to_table(columns=['id', 'class', 'names', 'geometry', 'source_tags'], filter=f).to_pylist():
            out.append({'id': r['id'], 'cls': r['class'], 'name': (r['names'] or {}).get('primary'),
                        'tags': dict(r['source_tags'] or []), 'g': json.loads(shapely.to_geojson(shapely.from_wkb(r['geometry'])))})
    return out


if cache and os.path.exists(cache):
    raw = json.load(open(cache))
else:
    raw = fetch()
    if cache: json.dump(raw, open(cache, 'w'))
raw.sort(key=lambda o: o['id'])

# one local metric plane per feature (only lengths / areas / proximity are measured in it)
def to_m(g, lat0, lon0):
    a, b = m_per_deg(lat0)
    return shapely.transform(g, lambda c: __import__('numpy').column_stack([(c[:, 0] - lon0) * b, (c[:, 1] - lat0) * a]))


lakes = []
for o in raw:
    if o['cls'] == 'dam': continue
    t = o['tags']
    if t.get('intermittent') == 'yes' or t.get('basin') in ('detention', 'infiltration', 'retention') or t.get('covered') == 'yes' or t.get('location') == 'underground': continue
    for p in shapely.get_parts(shapely.make_valid(shape(o['g']))):
        if p.geom_type != 'Polygon': continue
        c = p.centroid
        if not any(x0 < c.x < x1 and y0 < c.y < y1 for x0, y0, x1, y1 in boxes): continue
        m = to_m(p, c.y, c.x)
        if m.area < MIN_AREA: continue
        lakes.append({'o': o, 'p': p, 'm': m, 'lat': c.y, 'lon': c.x, 'area': m.area})
# a group outline ("Lacs Merlet") over its own lakes: keep the lakes
lakes.sort(key=lambda l: l['area'])
kept = []
for l in lakes:
    inner = [k for k in kept if k['p'].intersects(l['p']) and k['p'].intersection(l['p']).area > 0.5 * k['p'].area]
    if inner and sum(k['area'] for k in inner) > 0.5 * l['area']: continue
    kept = [k for k in kept if not any(k is i for i in inner)] + [l]
kept.sort(key=lambda l: (-round(l['lat'], 4), l['lon']))

dams = [shape(o['g']) for o in raw if o['cls'] == 'dam']
earth = [o['tags'].get('material') in ('stone', 'soil', 'earth', 'rock') for o in raw if o['cls'] == 'dam']


def enc(coords, lat0, lon0, closed):
    """metres -> [lat, lon, dlat, dlon, ...] in 1e-5 deg"""
    a, b = m_per_deg(lat0)
    pts = [(round((lat0 + y / a) * 1e5), round((lon0 + x / b) * 1e5)) for x, y in coords]
    if closed: pts = pts[:-1]
    out = list(pts[0])
    for q, p in zip(pts, pts[1:]): out += [p[0] - q[0], p[1] - q[1]]
    return out


rows, ndam = [], 0
for l in kept:
    o, lat0, lon0 = l['o'], l['lat'], l['lon']
    m = l['m'].simplify(TOL)
    rings = [m.exterior] + [h for h in m.interiors if shapely.Polygon(h).area > MIN_HOLE]
    e = {}
    if o['name']: e['name'] = o['name']
    if o['cls'] in ('reservoir', 'basin', 'water_storage') or o['tags'].get('landuse') == 'reservoir': e['res'] = 1
    ele = LEVELS.get(o['name'])
    if ele is None and e.get('res'):
        try: ele = float(o['tags'].get('ele', ''))
        except ValueError: pass
    if ele: e['ele'] = round(ele)
    e['rings'] = [enc(list(r.coords), lat0, lon0, True) for r in rings]
    segs, soft = [], False
    for d, ea in zip(dams, earth):
        if d.distance(l['p']) > 0.0006: continue
        near = shapely.segmentize(m.exterior, 3).intersection(to_m(d, lat0, lon0).buffer(DAM_NEAR))
        parts = [g for g in shapely.get_parts(near) if g.geom_type == 'LineString']
        if parts: segs += parts; soft = soft or ea
    if segs:
        u = shapely.union_all(segs)
        u = linemerge(u) if u.geom_type == 'MultiLineString' else u
        lines = [g.simplify(2.5) for g in shapely.get_parts(u) if g.geom_type == 'LineString' and g.length >= DAM_MIN]
        if lines:
            e['dams'] = [enc(list(g.coords), lat0, lon0, False) for g in lines]
            if soft: e['earth'] = 1
            ndam += len(lines)
    rows.append(e)

out = os.path.join(ROOT, 'src/config/lakes.js')
with open(out, 'w', encoding='utf-8', newline='\n') as f:
    f.write(f'''// GENERATED by tools/dem/lakes.py (Overture Maps {release}) — do not edit by hand.
// Real lakes, reservoirs and dams around the "Real Resorts", in latitude / longitude (src/world/lakes.js projects them into
// the window of a resort). rings: outline then islands, dams: the stretches of shore that are a dam; both coded
// [lat, lon, dlat, dlon, ...] in 1e-5 degree. res: reservoir, ele: full level (real m), earth: earth / rock-fill dam.
// Data © OpenStreetMap contributors, available under the Open Database License (ODbL), openstreetmap.org/copyright.
export const LAKES = [
''')
    for e in rows: f.write('  ' + json.dumps(e, ensure_ascii=False, separators=(',', ':')) + ',\n')
    f.write('];\n')
print(f'{len(rows)} lakes, {ndam} dams, {os.path.getsize(out) / 1024:.0f} KB')
