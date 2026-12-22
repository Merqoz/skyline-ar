"""
The sky model: a small fully-convolutional network, ~40k weights.

In:  an RGB picture, 0…1, any size divisible by 16 (the app feeds 160 × 352).
Out: three scores per pixel at half the size — sky, land, near (softmax them).

It is written as a list of plain steps (OPS) that this file runs with JAX for
training and that js/ai/skynet.js runs in the browser from the exported
weights — the same steps, in the same order, so the two agree:

  conv  3×3 convolution (stride s), with bias; ReLU if relu
  dw    3×3 depthwise convolution (stride s, dilation d), with bias; ReLU if relu
  pw    1×1 convolution, with bias; ReLU if relu
  add   a + b
  up2   twice the size, bilinear (half-pixel centres, edges held)
  cat   channels of a, then of b
  gap   the mean over the picture (1 × 1), then added back everywhere (with 'addb')

Zero padding everywhere; a stride-2 step's output pixel i reads input pixels
2i − 1 … 2i + 1.
"""
import jax
import jax.numpy as jnp
import numpy as np
from jax import lax


def _ops():
    ops = []

    def dsep(name, src, dst, cin, cout, s=1, d=1, last_relu=True):
        ops.append(dict(op='dw', name=f'{name}.dw', src=src, dst='t', c=cin, s=s, d=d, relu=True))
        ops.append(dict(op='pw', name=f'{name}.pw', src='t', dst=dst, cin=cin, cout=cout, relu=last_relu))

    def res(name, x, c, d=1):
        dsep(name, x, 'r', c, c, d=d, last_relu=False)
        ops.append(dict(op='add', a=x, b='r', dst=x))

    ops.append(dict(op='conv', name='stem', src='x', dst='e1', cin=3, cout=16, s=2, relu=True))
    res('b1', 'e1', 16)
    dsep('b2', 'e1', 'e2', 16, 32, s=2)
    res('b3', 'e2', 32)
    dsep('b4', 'e2', 'e3', 32, 48, s=2)
    res('b5', 'e3', 48)
    dsep('b6', 'e3', 'e4', 48, 64, s=2)
    res('b7', 'e4', 64, d=2)
    res('b8', 'e4', 64, d=4)
    ops.append(dict(op='gap', src='e4', dst='g'))
    ops.append(dict(op='pw', name='ctx', src='g', dst='g', cin=64, cout=64, relu=True))
    ops.append(dict(op='addb', a='e4', b='g', dst='e4'))
    for lvl, (skip, cs, cin, c) in enumerate([('e3', 48, 64, 48), ('e2', 32, 48, 32), ('e1', 16, 32, 16)]):
        n = 3 - lvl
        ops.append(dict(op='up2', src='e4' if lvl == 0 else f'd{n + 1}', dst='u'))
        ops.append(dict(op='cat', a='u', b=skip, dst='u'))
        ops.append(dict(op='pw', name=f'd{n}a', src='u', dst=f'd{n}', cin=cin + cs, cout=c, relu=True))
        res(f'd{n}b', f'd{n}', c)
    ops.append(dict(op='pw', name='head', src='d1', dst='y', cin=16, cout=3, relu=False))
    return ops


OPS = _ops()


def init(seed=0):
    """He-initialised weights; residual branches start near zero."""
    rng = np.random.default_rng(seed)
    p = {}
    for o in OPS:
        if o['op'] == 'conv':
            fan = 9 * o['cin']
            p[o['name']] = (rng.normal(0, np.sqrt(2 / fan), (3, 3, o['cin'], o['cout'])).astype(np.float32),
                            np.zeros(o['cout'], np.float32))
        elif o['op'] == 'dw':
            p[o['name']] = (rng.normal(0, np.sqrt(2 / 9), (3, 3, 1, o['c'])).astype(np.float32),
                            np.zeros(o['c'], np.float32))
        elif o['op'] == 'pw':
            g = 0.1 if not o['relu'] and o['name'] != 'head' else 1.0
            p[o['name']] = (rng.normal(0, g * np.sqrt(2 / o['cin']), (1, 1, o['cin'], o['cout'])).astype(np.float32),
                            np.zeros(o['cout'], np.float32))
    return {k: (jnp.asarray(w), jnp.asarray(b)) for k, (w, b) in p.items()}


def _conv(x, w, b, s=1, d=1, groups=1):
    k = w.shape[0]
    pad = d * (k // 2)
    y = lax.conv_general_dilated(x, w, (s, s), [(pad, pad), (pad, pad)], rhs_dilation=(d, d),
                                 dimension_numbers=('NHWC', 'HWIO', 'NHWC'), feature_group_count=groups)
    return y + b


def up2(x):
    """Twice the size, bilinear with half-pixel centres, edges held: out[2k] = ¼·in[k−1] + ¾·in[k], out[2k+1] = ¾·in[k] + ¼·in[k+1]."""
    def axis(x, ax):
        n = x.shape[ax]
        prev = jnp.concatenate([lax.slice_in_dim(x, 0, 1, axis=ax), lax.slice_in_dim(x, 0, n - 1, axis=ax)], axis=ax)
        nxt = jnp.concatenate([lax.slice_in_dim(x, 1, n, axis=ax), lax.slice_in_dim(x, n - 1, n, axis=ax)], axis=ax)
        even = 0.25 * prev + 0.75 * x
        odd = 0.75 * x + 0.25 * nxt
        y = jnp.stack([even, odd], axis=ax + 1)
        shape = list(x.shape)
        shape[ax] = 2 * n
        return y.reshape(shape)
    return axis(axis(x, 1), 2)


def forward(p, x):
    """x: (N, H, W, 3), 0…1 → scores (N, H/2, W/2, 3)."""
    v = {'x': x - 0.5}
    relu = jax.nn.relu
    for o in OPS:
        op = o['op']
        if op == 'conv':
            y = _conv(v[o['src']], *p[o['name']], s=o['s'])
        elif op == 'dw':
            y = _conv(v[o['src']], *p[o['name']], s=o['s'], d=o['d'], groups=o['c'])
        elif op == 'pw':
            y = _conv(v[o['src']], *p[o['name']])
        elif op in ('add', 'addb'):
            y = v[o['a']] + v[o['b']]
        elif op == 'up2':
            y = up2(v[o['src']])
        elif op == 'cat':
            y = jnp.concatenate([v[o['a']], v[o['b']]], axis=-1)
        elif op == 'gap':
            y = jnp.mean(v[o['src']], axis=(1, 2), keepdims=True)
        else:
            raise ValueError(op)
        if o.get('relu'):
            y = relu(y)
        v[o['dst']] = y
    return v['y']


def count(p):
    return sum(int(np.prod(w.shape)) + int(np.prod(b.shape)) for w, b in p.values())


if __name__ == '__main__':
    import time
    p = init()
    print('weights', count(p))
    f = jax.jit(forward)
    x = jnp.zeros((1, 352, 160, 3))
    y = f(p, x)
    y.block_until_ready()
    t = time.time()
    for _ in range(10):
        f(p, x).block_until_ready()
    print('out', y.shape, f'{(time.time() - t) / 10 * 1000:.1f} ms a picture (JAX, CPU)')
