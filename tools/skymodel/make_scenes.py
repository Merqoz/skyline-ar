"""
Make N synthetic training pictures into two arrays on disk:
  <out>/scenes_img.npy  (N, 352, 160, 3) uint8 RGB
  <out>/scenes_lab.npy  (N, 352, 160, 3) uint8 class fractions (sky, land, near), summing to 255

  python3 make_scenes.py OUT N [WORKERS] [FIRST_SEED] [KIND]     (KIND: any, or cloudy)
"""
import os
import sys
import time
from multiprocessing import Pool

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scenes import make  # noqa: E402

H, W = 352, 160
KIND = sys.argv[5] if len(sys.argv) > 5 else 'any'


def one(seed):
    return make(seed, H, W, KIND)


if __name__ == '__main__':
    out, n = sys.argv[1], int(sys.argv[2])
    workers = int(sys.argv[3]) if len(sys.argv) > 3 else 2
    first = int(sys.argv[4]) if len(sys.argv) > 4 else 0
    os.makedirs(out, exist_ok=True)
    img = np.lib.format.open_memmap(f'{out}/scenes_img.npy', 'w+', np.uint8, (n, H, W, 3))
    lab = np.lib.format.open_memmap(f'{out}/scenes_lab.npy', 'w+', np.uint8, (n, H, W, 3))
    t = time.time()
    with Pool(workers) as pool:
        for i, (im, lb) in enumerate(pool.imap(one, range(first, first + n), chunksize=16)):
            img[i], lab[i] = im, lb
            if (i + 1) % 500 == 0:
                print(f'{i + 1}/{n}  {(time.time() - t) / (i + 1) * 1000:.0f} ms each', flush=True)
    img.flush()
    lab.flush()
    print('done', n, f'{time.time() - t:.0f} s')
