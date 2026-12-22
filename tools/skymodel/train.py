"""
Train the sky model on synthetic scenes (make_scenes.py) and on real photos
labelled sky / not sky by the teacher (teach.py).

  python3 train.py --data DIR --real PHOTOS_DIR --labels LABELS_DIR --out OUT_DIR
                   [--steps 6000] [--hold IMG_0709,IMG_0714] [--init CKPT.npz]

Synthetic pictures teach all three classes (sky, land, near); real ones teach
sky against the rest (the teacher cannot tell land from near). Pixels within
a few rows of the sky's edge count five times: the line is what Align uses.
Every --every steps: scores on held-out pictures, a checkpoint, a model file.
"""
import argparse
import glob
import os
import queue
import threading
import time

import cv2
import jax
import jax.numpy as jnp
import numpy as np
import optax

from export import export, load_checkpoint, save_checkpoint
from model import forward, init
from scenes import Canvas, draw_window, glass

H, W = 352, 160
h2, w2 = H // 2, W // 2
SKY, LAND, NEAR = 0, 1, 2


# ---- real photos: crops shaped like the app's view, labels at half size ----

def real_crops(photos, labels_dir, n_per, rng):
    imgs, labs = [], []
    for f in photos:
        name = os.path.splitext(os.path.basename(f))[0]
        bgr = cv2.imread(f)
        lab = cv2.imread(f'{labels_dir}/{name}.png', cv2.IMREAD_GRAYSCALE)
        PH, PW = lab.shape
        onehot = np.stack([(lab == 0), (lab == 1), (lab == 255)], -1).astype(np.float32)
        cmax = min(PW, int(PH * W / H))
        for _ in range(n_per):
            cw = int(rng.uniform(0.45, 1.0) * cmax)
            ch = int(cw * H / W)
            x0 = int(rng.uniform(0, PW - cw + 1))
            y0 = int(rng.uniform(0, PH - ch + 1))
            im = cv2.resize(bgr[y0:y0 + ch, x0:x0 + cw], (W, H), interpolation=cv2.INTER_AREA)[..., ::-1]
            fr = cv2.resize(onehot[y0:y0 + ch, x0:x0 + cw], (w2, h2), interpolation=cv2.INTER_AREA)
            lb = np.full((h2, w2), -1, np.int8)
            lb[fr[..., 0] >= 0.8] = 0
            lb[fr[..., 1] >= 0.8] = 1
            imgs.append(im)
            labs.append(lb)
    return np.stack(imgs), np.stack(labs)


def land_band(lb, rows=6):
    """Real photos say only sky or not: just under where their sky ends, call it land (3) — the ridge — for
    `rows` rows (half size), where nothing near was drawn over it. Without this, nothing on a real photo ever
    says land, and with window bars drawn over them saying near, the model slid into calling real ridges near."""
    lb = lb.copy()
    h = lb.shape[0]
    for x in range(lb.shape[1]):
        col = lb[:, x]
        hits = np.where((col[1:] == 1) & (col[:-1] == 0))[0]
        if len(hits):
            r = hits[0] + 1
            seg = col[r:r + rows]
            seg[seg == 1] = 3
            lb[r:min(h, r + rows), x] = seg
    return lb


def augment(rng, im, real):
    x = im.astype(np.float32) / 255
    if real and rng.random() < 0.4:
        x = cv2.GaussianBlur(x, (0, 0), rng.uniform(0.4, 1.4))
    x = x * rng.uniform(0.75, 1.3) * rng.uniform(0.9, 1.1, 3)
    m = x.mean()
    x = (x - m) * rng.uniform(0.7, 1.25) + m
    x = np.clip(x, 0, 1) ** rng.uniform(0.8, 1.25)
    x = x + rng.normal(0, rng.uniform(0, 0.02), x.shape)
    x = np.clip(x, 0, 1)
    if real and rng.random() < 0.4:
        u8 = (x * 255).astype(np.uint8)
        ok, enc = cv2.imencode('.jpg', u8, [cv2.IMWRITE_JPEG_QUALITY, int(rng.uniform(40, 92))])
        x = cv2.imdecode(enc, cv2.IMREAD_UNCHANGED).astype(np.float32) / 255
    return x


def half(lab_u8):
    """Synthetic labels (H×W×3 fractions × 255) at half size, as fractions."""
    return cv2.resize(lab_u8.astype(np.float32) / 255, (w2, h2), interpolation=cv2.INTER_AREA)


def crop_rows(rng, sky_rows, ch):
    """The first row of a crop ch rows high (full size): half the time round where the sky ends."""
    hi = H - ch
    if len(sky_rows) and rng.random() < 0.6:
        r = int(np.median(sky_rows)) * 2
        return int(np.clip(r - ch * rng.uniform(0.25, 0.75), 0, hi)) // 2 * 2
    return int(rng.integers(0, hi // 2 + 1)) * 2


def window_over(rng, im, lb):
    """Made-up window bars, a lamp, reflections drawn over a real crop: im (h×w×3 uint8), lb (h/2×w/2: 0 sky,
    1 not sky, −1 ignored). Where the bars are, the label is 2 (near, known); along their soft edges, ignored."""
    h, w = im.shape[:2]
    cv = Canvas(h, w)
    cv.img = im.astype(np.float32) / 255
    draw_window(rng, cv)
    if rng.random() < 0.6:
        glass(rng, cv)
    near = cv2.resize(cv.lab[..., NEAR], (w // 2, h // 2), interpolation=cv2.INTER_AREA)
    lb = lb.copy()
    lb[near > 0.15] = -1
    lb[near >= 0.85] = 2
    return (np.clip(cv.img, 0, 1) * 255 + 0.5).astype(np.uint8), lb


class Batches:
    """Batches made in a thread: n_syn synthetic and n_real real pictures each, crops ch rows high (all of it: H);
    on a share `overlay` of the real ones, made-up window bars and lamps drawn over them."""

    def __init__(self, syn_img, syn_lab, syn_idx, real_img, real_lab, n_syn, n_real, seed, ch=H, overlay=0.0, second=None, land_rows=0):
        self.q = queue.Queue(maxsize=6)
        self.args = (syn_img, syn_lab, syn_idx, real_img, real_lab, n_syn, n_real, ch, overlay, second, land_rows)
        self.rng = np.random.default_rng(seed)
        threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        syn_img, syn_lab, syn_idx, real_img, real_lab, n_syn, n_real, ch, overlay, second, land_rows = self.args
        sources = [(syn_img, syn_lab, syn_idx)]
        if second:                                         # (img, lab, idx, share): another set of scenes, drawn from that often
            sources.append(second[:3])
        share = second[3] if second else 0.0
        rng = self.rng
        n = n_syn + n_real
        c2 = ch // 2
        while True:
            x = np.zeros((n, ch, W, 3), np.float32)
            ys = np.zeros((n, c2, w2, 3), np.float32)
            yr = np.full((n, c2, w2), -1, np.int8)
            ws = np.zeros((n,), np.float32)
            for i in range(n_syn):
                si, sl, sx = sources[1] if second and rng.random() < share else sources[0]
                j = int(sx[rng.integers(len(sx))])
                im, lb = np.asarray(si[j]), half(np.asarray(sl[j]))
                y0 = crop_rows(rng, np.where((lb[:, :, SKY] < 0.5).any(1) & (lb[:, :, SKY] >= 0.5).any(1))[0], ch)
                im, lb = im[y0:y0 + ch], lb[y0 // 2:y0 // 2 + c2]
                if rng.random() < 0.5:
                    im, lb = im[:, ::-1], lb[:, ::-1]
                x[i] = augment(rng, im, False)
                ys[i] = lb
                ws[i] = 1
            for k in range(n_real):
                i = n_syn + k
                j = int(rng.integers(len(real_img)))
                im, lb = real_img[j], real_lab[j]
                y0 = crop_rows(rng, np.where(((lb == 0).any(1)) & ((lb == 1).any(1)))[0], ch)
                im, lb = im[y0:y0 + ch], lb[y0 // 2:y0 // 2 + c2]
                if rng.random() < 0.5:
                    im, lb = im[:, ::-1], lb[:, ::-1]
                if overlay and rng.random() < overlay:
                    im, lb = window_over(rng, np.ascontiguousarray(im), np.ascontiguousarray(lb))
                if land_rows:
                    lb = land_band(np.ascontiguousarray(lb), land_rows)
                x[i] = augment(rng, im, True)
                yr[i] = lb
            self.q.put((x, ys, yr, ws))

    def next(self):
        return self.q.get()


def edge_weight(sky):
    """1 + 4 where the sky's edge is within 2 pixels (sky: N×h×w, 0…1)."""
    s = sky[..., None]
    mx = jax.lax.reduce_window(s, -jnp.inf, jax.lax.max, (1, 5, 5, 1), (1, 1, 1, 1), 'SAME')
    mn = jax.lax.reduce_window(s, jnp.inf, jax.lax.min, (1, 5, 5, 1), (1, 1, 1, 1), 'SAME')
    return 1 + 4 * ((mx - mn)[..., 0] > 0.3)


def loss_fn(p, x, ys, yr, ws):
    z = forward(p, x)
    logp = jax.nn.log_softmax(z, -1)
    # synthetic: soft cross-entropy over the three classes
    ce = -jnp.sum(ys * logp, -1)
    w_syn = ws[:, None, None] * edge_weight(ys[..., SKY])
    # real: sky against the rest (0 sky, 1 not sky); 2 near (a window drawn over it); 3 land (just under the sky's edge); −1 ignored
    lse_rest = jax.nn.logsumexp(z[..., 1:], -1) - jax.nn.logsumexp(z, -1)
    bce = jnp.where(yr == 0, -logp[..., SKY], jnp.where(yr == 1, -lse_rest, jnp.where(yr == 2, -logp[..., NEAR],
                    jnp.where(yr == 3, -logp[..., LAND], 0.0))))
    w_real = (yr >= 0) * edge_weight((yr == 0).astype(jnp.float32))
    total = jnp.sum(w_syn * ce) + jnp.sum(w_real * bce)
    return total / (jnp.sum(w_syn) + jnp.sum(w_real) + 1e-6)


# ---- scores: the line between sky and land, column by column ----

def lines(cls):
    """For each column of a class map (h×w ints): the row where sky gives way to land, or −1 where
    there is none in the picture or something near stands in front (−2)."""
    h, w = cls.shape
    out = np.full(w, -1, np.int32)
    for x in range(w):
        col = cls[:, x]
        r = 0
        while r < h and col[r] != SKY:
            r += 1
        while r < h:
            while r < h and col[r] == SKY:
                r += 1
            if r >= h:
                break
            if col[r] == LAND and (r + 2 >= h or (col[r:r + 3] == LAND).sum() >= 2):
                out[x] = r
                break
            out[x] = -2                       # sky, then something near: look further down for sky again
            while r < h and col[r] != SKY:
                r += 1
    return out


def line_scores(pred_cls, true_cls):
    hit = false = miss = n = 0
    for pc, tc in zip(pred_cls, true_cls):
        lp, lt = lines(pc), lines(tc)
        for a, b in zip(lp, lt):
            if b >= 0:
                n += 1
                if a >= 0 and abs(a - b) <= 1:
                    hit += 1
                elif a < 0:
                    miss += 1
                else:
                    false += 1
            elif a >= 0:
                false += 1
                n += 1
    return dict(hit=hit / max(n, 1), false=false / max(n, 1), miss=miss / max(n, 1))


def evaluate(fwd, p, syn_img, syn_lab, val_idx, real_img, real_lab):
    out = {}
    pc, tc = [], []
    acc = []
    for k in range(0, len(val_idx), 16):
        idx = val_idx[k:k + 16]
        x = np.stack([np.asarray(syn_img[j]) for j in idx]).astype(np.float32) / 255
        z = np.asarray(fwd(p, x))
        t = np.stack([half(np.asarray(syn_lab[j])) for j in idx]).argmax(-1)
        c = z.argmax(-1)
        acc.append((c == t).mean())
        pc.extend(c)
        tc.extend(t)
    out['syn_acc'] = float(np.mean(acc))
    out.update({f'syn_{k}': v for k, v in line_scores(pc, tc).items()})
    if real_img is not None and len(real_img):
        inter = union = 0
        for k in range(0, len(real_img), 16):
            x = real_img[k:k + 16].astype(np.float32) / 255
            z = np.asarray(fwd(p, x))
            sky_p = z.argmax(-1) == SKY
            lb = real_lab[k:k + 16]
            m = lb >= 0
            inter += (sky_p & (lb == 0) & m).sum()
            union += ((sky_p | (lb == 0)) & m).sum()
        out['real_sky_iou'] = float(inter / max(union, 1))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', required=True)
    ap.add_argument('--real', required=True)
    ap.add_argument('--labels', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--steps', type=int, default=6000)
    ap.add_argument('--every', type=int, default=500)
    ap.add_argument('--lr', type=float, default=3e-3)
    ap.add_argument('--hold', default='IMG_0709,IMG_0714,IMG_0696')
    ap.add_argument('--init', default=None)
    ap.add_argument('--n_syn', type=int, default=6)
    ap.add_argument('--n_real', type=int, default=2)
    ap.add_argument('--limit', type=int, default=0, help='use only the first N synthetic pictures')
    ap.add_argument('--crop', type=int, default=192, help='rows of each training crop (a multiple of 16; 352: whole pictures)')
    ap.add_argument('--overlay', type=float, default=0.0, help='share of real crops with made-up window bars and lamps drawn over them')
    ap.add_argument('--warmup', type=int, default=200)
    ap.add_argument('--land_rows', type=int, default=0, help='on real photos, call this many rows (half size) under the sky\'s edge land')
    ap.add_argument('--minvis', type=float, default=0, help='train only on scenes whose ridge stands out by this much (visibility.npy beside the scenes: summed |RGB| difference across it)')
    ap.add_argument('--data2', default=None, help='another set of scenes (make_scenes.py), e.g. cloudy ones; its last 200 are held out')
    ap.add_argument('--mix2', type=float, default=0.4, help='share of synthetic pictures drawn from --data2')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    rng = np.random.default_rng(1)
    syn_img = np.load(f'{a.data}/scenes_img.npy', mmap_mode='r')
    syn_lab = np.load(f'{a.data}/scenes_lab.npy', mmap_mode='r')
    n = min(len(syn_img), a.limit) if a.limit else len(syn_img)
    nv = min(320, n // 10)
    val_idx = np.arange(n - nv, n)
    tr_idx = np.arange(0, n - nv)
    if a.minvis:
        vis = np.load(f'{a.data}/visibility.npy')[:n - nv]
        tr_idx = tr_idx[vis >= a.minvis]
        print(f'synthetic scenes with a ridge that can be seen (≥ {a.minvis}): {len(tr_idx)} of {n - nv}', flush=True)
    hold = set(a.hold.split(',')) if a.hold else set()
    photos = sorted(glob.glob(f'{a.real}/*.jpg'))
    photos = [f for f in photos if os.path.exists(f"{a.labels}/{os.path.splitext(os.path.basename(f))[0]}.png")]
    tr_ph = [f for f in photos if os.path.splitext(os.path.basename(f))[0] not in hold]
    va_ph = [f for f in photos if os.path.splitext(os.path.basename(f))[0] in hold]
    print('real photos: train', [os.path.basename(f) for f in tr_ph], 'held out', [os.path.basename(f) for f in va_ph], flush=True)
    real_img, real_lab = real_crops(tr_ph, a.labels, 300, rng) if tr_ph else (np.zeros((0, H, W, 3), np.uint8), None)
    vreal_img, vreal_lab = real_crops(va_ph, a.labels, 40, np.random.default_rng(7)) if va_ph else (None, None)
    n_real = a.n_real if len(real_img) else 0
    second, val2 = None, None
    if a.data2:
        img2 = np.load(f'{a.data2}/scenes_img.npy', mmap_mode='r')
        lab2 = np.load(f'{a.data2}/scenes_lab.npy', mmap_mode='r')
        n2 = len(img2)
        tr2 = np.arange(0, n2 - 200)
        if a.minvis and os.path.exists(f'{a.data2}/visibility.npy'):
            tr2 = tr2[np.load(f'{a.data2}/visibility.npy')[:n2 - 200] >= a.minvis]
        second = (img2, lab2, tr2, a.mix2)
        val2 = (img2, lab2, np.arange(n2 - 200, n2))
        print(f'second set: {len(tr2)} scenes to train on, 200 held out, {a.mix2:.0%} of the synthetic pictures', flush=True)
    batches = Batches(syn_img, syn_lab, tr_idx, real_img, real_lab, a.n_syn + (a.n_real - n_real), n_real, seed=2, ch=a.crop, overlay=a.overlay, second=second, land_rows=a.land_rows)

    p = load_checkpoint(a.init) if a.init else init(0)
    p = {k: (jnp.asarray(w), jnp.asarray(b)) for k, (w, b) in p.items()}
    sched = optax.warmup_cosine_decay_schedule(0.0, a.lr, min(a.warmup, a.steps // 10), a.steps, a.lr * 0.03)
    opt = optax.chain(optax.clip_by_global_norm(1.0), optax.adamw(sched, weight_decay=1e-5))
    st = opt.init(p)

    @jax.jit
    def step(p, st, x, ys, yr, ws):
        l, g = jax.value_and_grad(loss_fn)(p, x, ys, yr, ws)
        up, st = opt.update(g, st, p)
        return optax.apply_updates(p, up), st, l

    fwd = jax.jit(forward)
    t0 = time.time()
    run = 0.0
    for i in range(1, a.steps + 1):
        x, ys, yr, ws = batches.next()
        p, st, l = step(p, st, x, ys, yr, ws)
        run = 0.98 * run + 0.02 * float(l) if i > 1 else float(l)
        if i % 50 == 0:
            print(f'step {i}  loss {run:.4f}  {(time.time() - t0) / i:.2f} s/step', flush=True)
        if i % a.every == 0 or i == a.steps:
            sc = evaluate(fwd, p, syn_img, syn_lab, val_idx, vreal_img, vreal_lab)
            if val2:
                sc.update({f'set2_{k[4:]}': v for k, v in evaluate(fwd, p, *val2, None, None).items() if k.startswith('syn_')})
            print(f'  eval {i}: ' + '  '.join(f'{k} {v:.3f}' for k, v in sc.items()), flush=True)
            save_checkpoint(p, f'{a.out}/ckpt.npz')
            export(p, f'{a.out}/sky.bin', {'trained': {'steps': i, **{k: round(v, 4) for k, v in sc.items()}}})


if __name__ == '__main__':
    main()
