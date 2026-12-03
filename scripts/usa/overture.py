"""Overture Maps buildings for the USA mode (scripts/usa/buildings.mjs runs this with DuckDB from .cache/usa/venv).

  python overture.py list <release> <out.json>
      the building files of the release that touch the US (STAC index), with their sizes
  python overture.py blocks <parquet dir> <out dir> [workers]
      every building, sorted into the z10 block and z14 tile of its footprint's centre, one file per block in the
      builder's format (scripts/usa/lib/adapter.mjs reads it), <out dir>/<bx>-<by>.bin:
        b'OVB1', u32 tiles, then per tile u8 x, u8 y (in the block, 0..15), u32 offset, u32 length; then per tile
        gzip of records: f32 height (0 = none), u8 floors, u8 class code, u16 n, n × (i32 x, i32 y)
      x, y: Mercator metres × 10 from the block's north-west corner (outer ring only, no closing point)

Licences: Overture buildings theme ODbL (OpenStreetMap ODbL, Microsoft ML footprints, Esri Community Maps CC BY 4.0).
"""
import gzip
import json
import math
import os
import struct
import sys
from concurrent.futures import ProcessPoolExecutor

import duckdb

# the parts of the US (lon/lat boxes w, s, e, n): the 48 states, Alaska (both sides of 180°), Hawaii, Puerto Rico
# and the Virgin Islands, Guam and the Northern Marianas, American Samoa
US_BOXES = [
    (-124.9, 24.3, -66.8, 49.5), (-180.0, 51.0, -129.9, 71.6), (172.0, 51.0, 180.0, 53.2), (-178.5, 18.8, -154.7, 28.5),
    (-67.4, 17.6, -64.5, 18.6), (144.5, 13.1, 146.2, 20.7), (-171.2, -14.7, -168.0, -11.0),
]
CLASS = {  # Overture class -> code (the adapter maps codes to the model's building types)
    'house': 1, 'detached': 1, 'semidetached_house': 1, 'terrace': 1, 'bungalow': 1, 'cabin': 1, 'farm': 1, 'hut': 1,
    'static_caravan': 1, 'residential': 2, 'apartments': 3, 'dormitory': 3,
    'commercial': 4, 'retail': 4, 'office': 4, 'hotel': 4, 'supermarket': 4, 'kiosk': 4,
    'industrial': 5, 'warehouse': 5, 'factory': 5, 'manufacture': 5, 'hangar': 5, 'storage_tank': 5, 'service': 5,
    'transportation': 5, 'barn': 6, 'shed': 6, 'garage': 6, 'garages': 6, 'carport': 6, 'greenhouse': 6,
    'farm_auxiliary': 6, 'cowshed': 6, 'roof': 6,
    'school': 7, 'university': 7, 'college': 7, 'kindergarten': 7, 'hospital': 7, 'civic': 7, 'government': 7,
    'public': 7, 'fire_station': 7, 'police': 7, 'museum': 7, 'library': 7, 'sports_hall': 7, 'stadium': 7,
    'church': 8, 'chapel': 8, 'cathedral': 8, 'religious': 8, 'mosque': 8, 'synagogue': 8, 'temple': 8,
}
SUBTYPE = {'residential': 2, 'commercial': 4, 'entertainment': 4, 'industrial': 5, 'transportation': 5, 'service': 5,
           'agricultural': 6, 'outbuilding': 6, 'civic': 7, 'education': 7, 'medical': 7, 'military': 7, 'religious': 8}
WORLD = 2 * math.pi * 6378137


def mx(lon): return (lon / 360 + 0.5) * WORLD
def my(lat): return (0.5 - math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) / (2 * math.pi)) * WORLD


def list_files(release, out):
    con = duckdb.connect()
    con.execute("INSTALL httpfs; LOAD httpfs;")
    cond = ' OR '.join(f'(bbox.xmax >= {w} AND bbox.xmin <= {e} AND bbox.ymax >= {s} AND bbox.ymin <= {n})' for w, s, e, n in US_BOXES)
    rows = con.execute(f"""SELECT assets.aws.href AS url, num_rows FROM 'https://stac.overturemaps.org/{release}/collections.parquet'
                            WHERE collection = 'building' AND ({cond}) ORDER BY url""").fetchall()
    json.dump([{'url': u, 'rows': r} for u, r in rows], open(out, 'w'), indent=1)
    print(f'{len(rows)} files, {sum(r for _, r in rows):,} rows')


def wkb_outer(b, o=0):
    """outer ring of a WKB (Multi)Polygon as a flat list [lon, lat, ...], without the closing point"""
    le = b[o] == 1
    e = '<' if le else '>'
    t = struct.unpack_from(e + 'I', b, o + 1)[0] % 1000
    if t == 6:  # multipolygon: its largest part (by vertex count)
        n = struct.unpack_from(e + 'I', b, o + 5)[0]
        p = o + 9
        best = None
        for _ in range(n):
            ring, p = wkb_polygon(b, p)
            if ring and (best is None or len(ring) > len(best)):
                best = ring
        return best
    if t == 3:
        return wkb_polygon(b, o)[0]
    return None


def wkb_polygon(b, o):
    e = '<' if b[o] == 1 else '>'
    nr = struct.unpack_from(e + 'I', b, o + 5)[0]
    p = o + 9
    outer = None
    for r in range(nr):
        n = struct.unpack_from(e + 'I', b, p)[0]
        p += 4
        if r == 0:
            outer = list(struct.unpack_from(e + f'{2 * n}d', b, p))[:-2]
        p += 16 * n
    return outer, p


def convert_file(args):
    path, out_dir, idx = args
    con = duckdb.connect()
    con.execute("SET threads TO 2; SET enable_progress_bar = false; INSTALL spatial; LOAD spatial; SET geometry_always_xy = true;")
    q = con.execute(f"""SELECT height, num_floors, class, subtype, ST_AsWKB(geometry) FROM read_parquet('{path}')
                        WHERE NOT coalesce(is_underground, false)""")
    blocks = {}  # (bx, by) -> bytearray
    count = 0
    while True:
        batch = q.fetchmany(200000)
        if not batch:
            break
        for h, nf, cls, sub, geom in batch:
            ring = wkb_outer(bytes(geom)) if geom is not None else None
            if not ring or len(ring) < 6:
                continue
            # the block of the footprint's centre (mean of its vertices)
            n = len(ring) // 2
            cx = sum(ring[0::2]) / n
            cy = sum(ring[1::2]) / n
            if not any(w <= cx <= e and s <= cy <= nn for w, s, e, nn in US_BOXES):
                continue
            bs = WORLD / 1024
            bx = int(mx(cx) // bs)
            by = int(my(cy) // bs)
            x0, y0 = bx * bs, by * bs
            buf = blocks.setdefault((bx, by), bytearray())
            hh = float(h) if h is not None and h > 0 else 0.0
            fl = min(255, int(nf)) if nf is not None and nf > 0 else 0
            ts = bs / 16  # the z14 tile in the block
            lx, ly = min(15, int((mx(cx) - x0) // ts)), min(15, int((my(cy) - y0) // ts))
            buf += struct.pack('<BBfBBH', lx, ly, hh, fl, CLASS.get(cls or '', SUBTYPE.get(sub or '', 0)), min(n, 65535))
            for k in range(min(n, 65535)):
                buf += struct.pack('<ii', int(round((mx(ring[2 * k]) - x0) * 10)), int(round((my(ring[2 * k + 1]) - y0) * 10)))
            count += 1
    for (bx, by), buf in blocks.items():
        d = os.path.join(out_dir, f'{bx}-{by}')
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, f'part{idx:03d}.bin.tmp'), 'wb') as f:
            f.write(gzip.compress(bytes(buf), 6))
        os.replace(os.path.join(d, f'part{idx:03d}.bin.tmp'), os.path.join(d, f'part{idx:03d}.bin'))
    return path, count, len(blocks)


def merge(d):
    """one block's parts -> <block>.bin, its buildings grouped by z14 tile, with an index"""
    tiles = {}
    for f in sorted(os.listdir(d)):
        if not f.endswith('.bin'):
            continue
        b = gzip.decompress(open(os.path.join(d, f), 'rb').read())
        o = 0
        while o + 10 <= len(b):
            lx, ly, _, _, _, n = struct.unpack_from('<BBfBBH', b, o)
            size = 10 + 8 * n
            tiles.setdefault((lx, ly), bytearray()).extend(b[o + 2:o + size])
            o += size
    chunks = [(k, gzip.compress(bytes(v), 6)) for k, v in sorted(tiles.items())]
    head = 8 + 10 * len(chunks)
    out = bytearray(b'OVB1' + struct.pack('<I', len(chunks)))
    off = head
    for (lx, ly), c in chunks:
        out += struct.pack('<BBII', lx, ly, off, len(c))
        off += len(c)
    for _, c in chunks:
        out += c
    dst = d + '.bin'
    with open(dst + '.tmp', 'wb') as f:
        f.write(out)
    os.replace(dst + '.tmp', dst)
    for f in os.listdir(d):
        os.remove(os.path.join(d, f))
    os.rmdir(d)
    return len(chunks)


def blocks(src, out_dir, workers=6):
    files = sorted(os.path.join(src, f) for f in os.listdir(src) if f.endswith('.parquet'))
    os.makedirs(out_dir, exist_ok=True)
    done_list = os.path.join(out_dir, 'done.txt')
    done = set(open(done_list).read().split()) if os.path.exists(done_list) else set()
    todo = [(f, out_dir, i) for i, f in enumerate(files) if os.path.basename(f) not in done]
    total = 0
    with ProcessPoolExecutor(max_workers=int(workers)) as ex:
        for path, count, nb in ex.map(convert_file, todo):
            total += count
            with open(done_list, 'a') as f:
                f.write(os.path.basename(path) + '\n')
            print(f'{os.path.basename(path)}: {count:,} buildings in {nb} blocks', flush=True)
    print(f'converted: {total:,} buildings; merging the blocks', flush=True)
    dirs = [os.path.join(out_dir, d) for d in os.listdir(out_dir) if os.path.isdir(os.path.join(out_dir, d))]
    with ProcessPoolExecutor(max_workers=int(workers)) as ex:
        n = sum(ex.map(merge, dirs, chunksize=16))
    print(f'done: {total:,} buildings in {len(dirs)} blocks, {n:,} tiles')


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'list':
        list_files(sys.argv[2], sys.argv[3])
    elif cmd == 'blocks':
        blocks(sys.argv[2], sys.argv[3], *(sys.argv[4:5]))
    else:
        sys.exit(f'unknown command {cmd}')
