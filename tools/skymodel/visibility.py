"""
How well each synthetic scene's ridge can be seen: the summed |RGB| difference
between the 4 rows above and the 4 below where its sky gives way to land,
median over every 4th column (−1: no such place). Some scenes fade the land
into the haze until nothing is left to see; train.py --minvis leaves those out,
so the model is not taught to guess land where there is none to see.

  python3 visibility.py DIR        (DIR holds scenes_img.npy and scenes_lab.npy; writes visibility.npy)
"""
import sys

import numpy as np

if __name__ == '__main__':
    d = sys.argv[1]
    img = np.load(f'{d}/scenes_img.npy', mmap_mode='r')
    lab = np.load(f'{d}/scenes_lab.npy', mmap_mode='r')
    n, H, W = img.shape[:3]
    vis = np.full(n, -1, np.float32)
    for j in range(n):
        c = np.asarray(lab[j]).argmax(-1)
        im = np.asarray(img[j]).astype(np.float32)
        diffs = []
        for x in range(0, W, 4):
            col = c[:, x]
            idx = np.where((col[:-1] == 0) & (col[1:] == 1))[0]
            if not len(idx):
                continue
            r = idx[0] + 1
            if 5 <= r <= H - 5:
                diffs.append(np.abs(im[r - 5:r - 1, x].mean(0) - im[r + 1:r + 5, x].mean(0)).sum())
        if diffs:
            vis[j] = np.median(diffs)
    np.save(f'{d}/visibility.npy', vis)
    v = vis[vis >= 0]
    print(f'{len(v)} of {n} scenes have a skyline; contrast across it, quartiles: {np.percentile(v, [25, 50, 75]).round(1)}')
