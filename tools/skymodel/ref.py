"""
Reference scores for test/skymodel.test.mjs: the exported model run by the
training code (JAX) on a made-up picture the test draws the same way (sky, a
ridge, a dark bar, a lamp), at 40 pixels.

  python3 ref.py MODEL.bin OUT.json
"""
import json
import struct
import sys

import jax.numpy as jnp
import numpy as np

from model import OPS, forward


def read_bin(path):
    raw = open(path, 'rb').read()
    assert raw[:4] == b'SKY1'
    n = struct.unpack('<I', raw[4:8])[0]
    head = json.loads(raw[8:8 + n])
    start = (8 + n + 3) // 4 * 4
    data = np.frombuffer(raw[start:], '<f4')
    t = {k: data[v['offset']:v['offset'] + int(np.prod(v['shape']))].reshape(v['shape']) for k, v in head['tensors'].items()}
    return {o['name']: (jnp.asarray(t[o['name'] + '.w']), jnp.asarray(t[o['name'] + '.b'])) for o in OPS if o['op'] in ('conv', 'dw', 'pw')}


def ref_picture(w, h):
    """As refPicture() in the test: float64 throughout, rounded half to even like a Uint8ClampedArray."""
    img = np.zeros((h, w, 3))
    for y in range(h):
        for x in range(w):
            ridge = h * 0.45 + h * 0.08 * np.sin(x / w * 7) + h * 0.05 * abs(np.sin(x / w * 23))
            c = [120 + y * 0.3, 160 + y * 0.2, 230]
            if y > ridge:
                c = [70 + (x % 7), 82 + (y % 5), 64]
            if abs(x - w * 0.62) < w * 0.04:
                c = [30, 28, 26]
            if np.hypot(x - w * 0.3, y - h * 0.25) < w * 0.06:
                c = [40, 30, 20]
            img[y, x] = c
    return np.clip(np.round(img), 0, 255).astype(np.uint8)


if __name__ == '__main__':
    p = read_bin(sys.argv[1])
    w, h = 64, 128
    img = ref_picture(w, h)
    z = np.asarray(forward(p, jnp.asarray(img[None].astype(np.float32) / 255)))[0]
    flat = z.reshape(-1, 3)
    idx = np.linspace(0, len(flat) - 1, 40).astype(int)
    out = {'w': w, 'h': h, 'samples': [{'i': int(i), 'v': [round(float(v), 6) for v in flat[i]]} for i in idx]}
    json.dump(out, open(sys.argv[2], 'w'), indent=0)
    print('wrote', sys.argv[2], 'from', sys.argv[1])
