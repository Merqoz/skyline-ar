"""
Label real photos sky / not sky with a teacher model, for training the sky model.

The teacher is Depth Anything V2 Small (Apache-2.0; only the Small model is),
exported to ONNX by fabio-sim/Depth-Anything-ONNX (Apache-2.0), release v2.0.0:
  https://github.com/fabio-sim/Depth-Anything-ONNX/releases/download/v2.0.0/depth_anything_v2_vits.onnx
It gives relative nearness; the sky comes out as zero.

Seen whole, a far range on the horizon is only a few rows high and the teacher
calls it sky; zoomed in, it gets it, but now and then calls a dark cloud bank
land. So each photo is read whole and in squares of three sizes across the
horizon, and a pixel is labelled only where the reads agree:
  sky      no read says land, and at least one says sky
  not sky  at least two say land, and no more say sky than land — or the
           only read there (away from the horizon) says land
  ignored  otherwise (255)

  python3 teach.py TEACHER.onnx OUT_DIR photo.jpg [photo.jpg …]
writes OUT_DIR/<name>.png: 0 sky, 1 not sky, 255 ignored, at the photo's size.
"""
import os
import sys

import cv2
import numpy as np
import onnxruntime as ort

MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)
SKY_BELOW, LAND_ABOVE = 0.0015, 0.004       # nearness, as a share of the read's own highest (at least 2)


class Teacher:
    def __init__(self, path):
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        self.sess = ort.InferenceSession(path, opts, providers=['CPUExecutionProvider'])
        self.name = self.sess.get_inputs()[0].name

    def votes(self, bgr):
        """−1 sky, +1 land, 0 unsure, at the crop's size."""
        h, w = bgr.shape[:2]
        x = cv2.resize(bgr, (518, 518), interpolation=cv2.INTER_AREA)[:, :, ::-1].astype(np.float32) / 255
        x = ((x - MEAN) / STD).transpose(2, 0, 1)[None]
        d = self.sess.run(None, {self.name: x})[0][0]
        r = d / max(float(d.max()), 2.0)
        v = np.zeros_like(r, np.int8)
        v[r < SKY_BELOW] = -1
        v[r > LAND_ABOVE] = 1
        return cv2.resize(v, (w, h), interpolation=cv2.INTER_NEAREST)


def starts(total, size, step):
    if size >= total:
        return [0]
    s = list(range(0, total - size, step)) + [total - size]
    return sorted(set(s))


def label(teacher, bgr):
    H, W = bgr.shape[:2]
    n_sky = np.zeros((H, W), np.int16)
    n_land = np.zeros((H, W), np.int16)
    n_read = np.zeros((H, W), np.int16)

    def add(y0, x0, crop):
        v = teacher.votes(crop)
        h, w = v.shape
        n_sky[y0:y0 + h, x0:x0 + w] += v < 0
        n_land[y0:y0 + h, x0:x0 + w] += v > 0
        n_read[y0:y0 + h, x0:x0 + w] += 1

    add(0, 0, bgr)                                       # whole
    # the horizon: the median row where the whole read first says land, and 400 px either way
    first = np.argmax(n_land > 0, axis=0)
    first = first[(n_land > 0).any(axis=0)]
    hz = int(np.median(first)) if len(first) else H // 2
    lo, hi = max(0, hz - 400), min(H, hz + 400)
    for size in (int(min(W, H) * 0.6), int(min(W, H) * 0.4), int(min(W, H) * 0.27)):
        for y0 in starts(hi - lo, size, size // 2):
            for x0 in starts(W, size, size // 2):
                add(lo + y0, x0, bgr[lo + y0:lo + y0 + size, x0:x0 + size])
    return n_sky, n_land, n_read


def decide(n_sky, n_land, n_read):
    out = np.full(n_sky.shape, 255, np.uint8)
    out[(n_land == 0) & (n_sky >= 1)] = 0
    out[((n_land >= 2) & (n_land >= n_sky)) | ((n_read == 1) & (n_land == 1))] = 1
    return out


if __name__ == '__main__':
    teacher = Teacher(sys.argv[1])
    out = sys.argv[2]
    os.makedirs(out, exist_ok=True)
    for f in sys.argv[3:]:
        if os.path.exists(f"{out}/{os.path.splitext(os.path.basename(f))[0]}_votes.npz"):
            continue
        bgr = cv2.imread(f)
        votes = label(teacher, bgr)
        lab = decide(*votes)
        name = os.path.splitext(os.path.basename(f))[0]
        np.savez_compressed(f'{out}/{name}_votes.npz', sky=votes[0], land=votes[1], read=votes[2])
        cv2.imwrite(f'{out}/{name}.png', lab)
        print(name, bgr.shape, 'sky %.2f not %.2f ignored %.2f' % ((lab == 0).mean(), (lab == 1).mean(), (lab == 255).mean()), flush=True)
