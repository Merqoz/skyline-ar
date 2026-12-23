"""
A second teacher for real photos: the small sky model xiongzhu666 trained with
U²-Net (U²-NetP, MIT; github.com/xiongzhu666/Sky-Segmentation-and-Post-processing,
file skysegsmall_sim-opt-fp16 for ncnn). Trained on real photos, it calls
clouds sky — dark, sunlit, overcast — where Depth Anything and our own model
waver. It knows nothing of window bars or lamps (only sky or not), and is far
too slow for the phone (½ s a picture natively), so it only labels photos here.

Each photo is read whole and in squares as wide as the app's view down the
horizon band (each squashed to 384 × 384, the model's size), and the reads
are averaged. A pixel is sky at 0.85 or more, not sky at 0.15 or less, else
unsure. Where teach.py's labels (Depth Anything, three zoom levels) are in
LABELS_DIR, the two must not contradict each other: where one says sky and
the other land, the pixel is left unsure.

  pip install ncnn
  python3 teach2.py MODEL_DIR LABELS_DIR OUT_DIR photo.jpg [photo.jpg …]
writes OUT_DIR/<name>.png: 0 sky, 1 not sky, 255 unsure, at the photo's size.
"""
import os
import sys

import cv2
import ncnn
import numpy as np

SIZE = 384


class U2:
    def __init__(self, model_dir):
        self.net = ncnn.Net()
        self.net.opt.num_threads = 2
        self.net.load_param(f'{model_dir}/skysegsmall_sim-opt-fp16.param')
        self.net.load_model(f'{model_dir}/skysegsmall_sim-opt-fp16.bin')

    def sky(self, rgb):
        """Chance of sky for each pixel of an RGB picture, at its own size."""
        h, w = rgb.shape[:2]
        m = ncnn.Mat.from_pixels_resize(np.ascontiguousarray(rgb).tobytes(), ncnn.Mat.PixelType.PIXEL_RGB, w, h, SIZE, SIZE)
        m.substract_mean_normalize([0.485 * 255, 0.456 * 255, 0.406 * 255], [1 / 0.229 / 255, 1 / 0.224 / 255, 1 / 0.225 / 255])
        ex = self.net.create_extractor()
        ex.input('input.1', m)
        _, out = ex.extract('1959')
        return cv2.resize(np.array(out, np.float32).reshape(SIZE, SIZE), (w, h), interpolation=cv2.INTER_LINEAR)


def starts(total, size, step):
    if size >= total:
        return [0]
    return sorted(set(list(range(0, total - size, step)) + [total - size]))


def label(u2, rgb):
    H, W = rgb.shape[:2]
    acc = u2.sky(rgb)
    n = np.ones((H, W), np.float32)
    # squares as wide as the app's view of a portrait photo, along the band where the whole read's sky ends
    rows = np.where(((acc[:-1] >= 0.5) & (acc[1:] < 0.5)).any(axis=1))[0]
    hz = int(np.median(rows)) if len(rows) else H // 2
    size = min(W, H, int(round(min(W, H) * 0.6)))
    for y0 in starts(H, size, size // 2):
        if y0 + size < hz - size or y0 > hz + size // 2:
            continue
        for x0 in starts(W, size, size // 2):
            acc[y0:y0 + size, x0:x0 + size] += u2.sky(rgb[y0:y0 + size, x0:x0 + size])
            n[y0:y0 + size, x0:x0 + size] += 1
    p = acc / n
    out = np.full((H, W), 255, np.uint8)
    out[p >= 0.85] = 0
    out[p <= 0.15] = 1
    return out


if __name__ == '__main__':
    u2 = U2(sys.argv[1])
    da_dir, out = sys.argv[2], sys.argv[3]
    os.makedirs(out, exist_ok=True)
    for f in sys.argv[4:]:
        name = os.path.splitext(os.path.basename(f))[0]
        rgb = cv2.imread(f)[..., ::-1]
        lab = label(u2, rgb)
        da = cv2.imread(f'{da_dir}/{name}.png', cv2.IMREAD_GRAYSCALE) if da_dir and os.path.exists(f'{da_dir}/{name}.png') else None
        if da is not None:
            lab[((lab == 0) & (da == 1)) | ((lab == 1) & (da == 0))] = 255      # the teachers disagree: unsure
        cv2.imwrite(f'{out}/{name}.png', lab)
        print(name, rgb.shape[:2], 'sky %.2f  not %.2f  unsure %.2f' % ((lab == 0).mean(), (lab == 1).mean(), (lab == 255).mean()),
              '(with Depth Anything)' if da is not None else '', flush=True)
