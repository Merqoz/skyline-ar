"""
Write trained weights as the browser's model file (read by js/ai/skynet.js):
'SKY1', the header's length (uint32 LE), the header (JSON: the steps and where
each weight array starts), padding to 4 bytes, then the weights as float32 LE.
Weight arrays keep their training layout: conv HWIO (3,3,in,out), depthwise
(3,3,1,c), 1×1 (1,1,in,out) — row-major.

  python3 export.py CHECKPOINT.npz OUT.bin
"""
import json
import struct
import sys

import numpy as np

from model import OPS


def export(params, path, meta=None):
    tensors, chunks, off = {}, [], 0
    for o in OPS:
        if o['op'] not in ('conv', 'dw', 'pw'):
            continue
        w, b = params[o['name']]
        for suffix, arr in (('w', np.asarray(w, np.float32)), ('b', np.asarray(b, np.float32))):
            tensors[f"{o['name']}.{suffix}"] = {'shape': list(arr.shape), 'offset': off}
            chunks.append(arr.ravel())
            off += arr.size
    head = {'version': 1, 'classes': ['sky', 'land', 'near'], 'input': 'RGB 0..1 minus 0.5, sides multiples of 16',
            'output': 'scores at half size', 'ops': OPS, 'tensors': tensors, **(meta or {})}
    hb = json.dumps(head, separators=(',', ':'), ensure_ascii=True).encode()
    with open(path, 'wb') as f:
        f.write(b'SKY1')
        f.write(struct.pack('<I', len(hb)))
        f.write(hb)
        f.write(b'\0' * ((-(8 + len(hb))) % 4))
        f.write(np.concatenate(chunks).astype('<f4').tobytes())
    return off


def load_checkpoint(path):
    z = np.load(path)
    return {o['name']: (z[o['name'] + '.w'], z[o['name'] + '.b']) for o in OPS if o['op'] in ('conv', 'dw', 'pw')}


def save_checkpoint(params, path):
    np.savez(path, **{f'{k}.w': np.asarray(w) for k, (w, b) in params.items()},
             **{f'{k}.b': np.asarray(b) for k, (w, b) in params.items()})


if __name__ == '__main__':
    n = export(load_checkpoint(sys.argv[1]), sys.argv[2])
    print('weights', n)
