"""Mapterhorn terrain tiles (512 px lossless WebP, terrarium) -> the USA builder's elevation format, on all cores.

  python3 -I dem.py <webp dir> <dem dir>      <webp dir>/<x>-<y>.webp -> <dem dir>/<x>/<y>.dem, then the .webp goes

A .dem file: b'DEM1', u16 width, u16 height, u8 steps per metre (2: Mapterhorn's z12 heights are in half metres),
then zlib of the 2-D prediction residuals (v − (left + up − up-left), int16, low bytes then high bytes) of the
heights in steps. scripts/usa/lib/adapter.mjs reads it. An empty file: no tile (open sea).
Terrarium: h = R·256 + G + B/256 − 32768 metres (https://github.com/tilezen/joerd/blob/master/docs/formats.md).
"""
import os
import struct
import sys
import zlib
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from PIL import Image

STEPS = 2


def encode(h):
    v = np.clip(np.rint(h * STEPS), -32768, 32767).astype(np.int32)
    p = np.zeros_like(v)
    p[1:, 1:] = v[1:, :-1] + v[:-1, 1:] - v[:-1, :-1]
    p[0, 1:] = v[0, :-1]
    p[1:, 0] = v[:-1, 0]
    r = (v - p).astype(np.int16).view(np.uint16)
    planes = np.concatenate([(r & 255).astype(np.uint8).ravel(), (r >> 8).astype(np.uint8).ravel()])
    return b'DEM1' + struct.pack('<HHB', h.shape[1], h.shape[0], STEPS) + zlib.compress(planes.tobytes(), 6)


def convert(job):
    src, dst = job
    tmp = dst + '.tmp'
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if os.path.getsize(src) == 0:
        open(tmp, 'wb').close()
    else:
        a = np.asarray(Image.open(src).convert('RGB'), dtype=np.float64)
        h = a[:, :, 0] * 256 + a[:, :, 1] + a[:, :, 2] / 256 - 32768
        with open(tmp, 'wb') as f:
            f.write(encode(h))
    os.replace(tmp, dst)
    os.remove(src)
    return 1


def main(webp_dir, dem_dir):
    jobs = []
    for f in os.listdir(webp_dir):
        if not f.endswith('.webp'):
            continue
        x, y = f[:-5].split('-')
        jobs.append((os.path.join(webp_dir, f), os.path.join(dem_dir, x, y + '.dem')))
    n = 0
    with ProcessPoolExecutor(max_workers=max(1, (os.cpu_count() or 4) - 2)) as ex:
        for _ in ex.map(convert, jobs, chunksize=64):
            n += 1
            if n % 20000 == 0:
                print(f'  converted {n}/{len(jobs)}', flush=True)
    print(f'converted {n} elevation tiles', flush=True)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
