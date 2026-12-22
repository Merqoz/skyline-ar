"""
Synthetic training pictures for the sky model.

Each picture comes with a label map of three classes, as fractions per pixel:

  0 sky   open sky, clouds, the sun
  1 land  terrain the elevation model knows: mountains, hills, islands, the sea,
          the ground close by
  2 near  what it does not know: window frames and walls, lamps, curtains,
          railings, cables, houses, trees

The line Align fits is where sky meets land; where sky meets something near
(a window bar, a lamp, a tree) there is no line to fit. Pictures are drawn at
twice the size and averaged down, so edges are soft in the picture and in the
labels alike. numpy and OpenCV only; the same seed gives the same picture.
"""
import numpy as np
import cv2

SKY, LAND, NEAR = 0, 1, 2

# sky colours (top, horizon), RGB 0..1
PALETTES = [
    ((0.16, 0.36, 0.72), (0.72, 0.82, 0.92)),   # clear
    ((0.45, 0.60, 0.82), (0.86, 0.89, 0.93)),   # pale
    ((0.55, 0.58, 0.62), (0.78, 0.79, 0.80)),   # overcast
    ((0.80, 0.85, 0.92), (0.97, 0.97, 0.97)),   # bright, nearly white
    ((0.25, 0.35, 0.62), (0.98, 0.62, 0.30)),   # sunset
    ((0.10, 0.14, 0.32), (0.85, 0.45, 0.35)),   # dusk
    ((0.55, 0.62, 0.85), (0.95, 0.76, 0.72)),   # winter pastel
    ((0.30, 0.32, 0.36), (0.55, 0.56, 0.58)),   # dark grey
    ((0.35, 0.50, 0.75), (0.95, 0.85, 0.60)),   # low sun, golden
]
ROCK = [(0.15, 0.24, 0.15), (0.30, 0.25, 0.18), (0.35, 0.35, 0.37), (0.24, 0.29, 0.37),
        (0.20, 0.20, 0.22), (0.42, 0.38, 0.30), (0.10, 0.14, 0.12)]


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a + 1e-9), 0, 1)
    return t * t * (3 - 2 * t)


def vnoise(rng, h, w, base=4, octaves=5, rough=0.5, aniso=1.0):
    """Value noise, about −1…1: random grids resized and summed. aniso > 1 stretches it sideways."""
    out = np.zeros((h, w), np.float32)
    amp, tot = 1.0, 0.0
    for o in range(octaves):
        f = base * 2 ** o
        gw = max(2, int(f / aniso) + 2)
        gh = max(2, int(f * h / w) + 2)
        if gh > h or gw > w:
            break
        g = rng.standard_normal((gh, gw)).astype(np.float32)
        out += amp * cv2.resize(g, (w, h), interpolation=cv2.INTER_CUBIC)
        tot += amp
        amp *= rough
    return out / max(tot, 1e-6) * 0.7


def profile(rng, n, style):
    """A ridge along x, 0…1 high."""
    u = np.linspace(0, 1, n)
    if style == 'massif':                    # a few big tops with steep sides
        p = np.zeros(n)
        for _ in range(rng.integers(1, 4)):
            c, wd, ht = rng.uniform(-0.1, 1.1), rng.uniform(0.08, 0.4), rng.uniform(0.4, 1)
            p = np.maximum(p, ht * np.clip(1 - np.abs(u - c) / wd, 0, 1) ** rng.uniform(0.5, 1.4))
        p += 0.05 * rough_line(rng, n, 6, 0.55, linear=True)
    elif style == 'plateau':                 # flat tops, cliffs
        p = rough_line(rng, n, 4, 0.5)
        q = np.quantile(p, rng.uniform(0.3, 0.7))
        p = np.minimum(p, q) + 0.03 * rough_line(rng, n, 6, 0.6, linear=True)
    elif style == 'rolling':
        p = rough_line(rng, n, 5, 0.45)
    else:                                    # alpine: jagged
        p = 1 - np.abs(2 * rough_line(rng, n, 7, rng.uniform(0.45, 0.62), linear=True) - 1)
        p = p ** rng.uniform(0.8, 2.2)
    p = p - p.min()
    return p / max(p.max(), 1e-6)


def rough_line(rng, n, octaves, rough, linear=False):
    out = np.zeros(n)
    amp, tot = 1.0, 0.0
    for o in range(octaves):
        k = int(rng.integers(2, 5) * 2 ** o) + 2
        pts = rng.uniform(0, 1, k)
        if linear:
            seg = np.interp(np.linspace(0, k - 1, n), np.arange(k), pts)
        else:
            seg = cv2.resize(pts.reshape(1, -1).astype(np.float32), (n, 1), interpolation=cv2.INTER_CUBIC)[0]
        out += amp * seg
        tot += amp
        amp *= rough
    return out / tot


def jitter(rng, c, s=0.12):
    return np.clip(np.array(c) * rng.uniform(1 - s, 1 + s, 3) + rng.normal(0, s / 4, 3), 0, 1)


class Canvas:
    """The picture and its labels, painted back to front."""

    def __init__(self, h, w):
        self.h, self.w = h, w
        self.img = np.zeros((h, w, 3), np.float32)
        self.lab = np.zeros((h, w, 3), np.float32)
        self.lab[..., SKY] = 1
        self.yy, self.xx = np.mgrid[0:h, 0:w].astype(np.float32)

    def paint(self, mask, colour, cls):
        m = mask[..., None]
        self.img = self.img * (1 - m) + np.broadcast_to(colour, self.img.shape) * m
        if cls is not None:
            one = np.zeros(3, np.float32)
            one[cls] = 1
            self.lab = self.lab * (1 - m) + one * m


def draw_sky(rng, cv, hz, cloudy=False):
    h, w = cv.h, cv.w
    top, hor = PALETTES[rng.integers(len(PALETTES))]
    top, hor = jitter(rng, top), jitter(rng, hor)
    t = np.clip(cv.yy / max(hz, 1), 0, 1) ** rng.uniform(0.5, 2.5)
    sky = top * (1 - t[..., None]) + hor * t[..., None]
    sky *= (1 + rng.uniform(-0.12, 0.12) * (cv.xx / w - 0.5))[..., None]       # lighter towards one side
    sun = None
    if rng.random() < 0.45:
        sx, sy = rng.uniform(-0.3, 1.3) * w, hz - rng.uniform(-0.05, 0.6) * hz
        d = np.hypot(cv.xx - sx, cv.yy - sy)
        sc = jitter(rng, (1.0, 0.85, 0.6), 0.1)
        sky += sc * (rng.uniform(0.2, 0.9) * np.exp(-d / (rng.uniform(0.08, 0.5) * w)))[..., None]
        if rng.random() < 0.5:
            sky += (np.clip(1.5 - d / (0.02 * w), 0, 1) * 2)[..., None]
        sun = (sx, sy, sc)
    cv.img[:] = sky
    for _ in range(rng.integers(1, 3) if cloudy else 1):
        if not cloudy and rng.random() >= 0.75:
            break
        m, col = cloud_layer(rng, cv, hz, cloudy)
        if cloudy and rng.random() < 0.6:    # a bank just over the ridges, where it is easiest to take for land
            top = hz - rng.uniform(0.05, 0.35) * h
            band = rng.uniform(0.04, 0.2) * h
            m *= smoothstep(top - band, top, cv.yy) * smoothstep(hz + band * 0.5, hz - band * 0.2, cv.yy)
        cv.paint(m.astype(np.float32), col, SKY)
    return hor, sun


def cloud_layer(rng, cv, hz, cloudy=False):
    """A sheet of cloud: its cover (0…1 a pixel) and its colour — white, grey, storm-dark or lit by a low sun."""
    h, w = cv.h, cv.w
    n = vnoise(rng, h, w, base=rng.uniform(1.5, 6), octaves=6, rough=rng.uniform(0.45, 0.65), aniso=rng.uniform(1, 6))
    cover = rng.uniform(0.3, 0.9) if cloudy else rng.uniform(0.05, 0.95)
    th = np.quantile(n, 1 - cover)
    soft = rng.uniform(0.005, 0.15)
    m = smoothstep(th - soft, th + soft, n) * rng.uniform(0.6 if cloudy else 0.5, 1)
    if rng.random() < 0.5:                   # thicker near the horizon, or only up high
        m *= np.clip(cv.yy / max(hz, 1), 0, 1) if rng.random() < 0.5 else np.clip(1.3 - cv.yy / max(hz, 1), 0, 1)
    kind = rng.choice(['white', 'lit', 'dark'], p=[0.25, 0.3, 0.45] if cloudy else [0.6, 0.4, 0.0])
    lit = jitter(rng, {'white': (0.97, 0.96, 0.95), 'lit': (1.0, 0.72, 0.5), 'dark': (0.42, 0.43, 0.47)}[kind], 0.1)
    dark = lit * rng.uniform(0.3, 0.8)
    shade = smoothstep(-0.4, 0.4, vnoise(rng, h, w, base=3, octaves=4))
    return m, lit * (1 - shade[..., None]) + dark * shade[..., None]


def draw_sea(rng, cv, hz, hor, sun):
    h, w = cv.h, cv.w
    base = np.clip(hor * rng.uniform(0.45, 0.9) + jitter(rng, (0.05, 0.1, 0.15), 0.5) * rng.uniform(0, 0.5), 0, 1)
    deep = base * rng.uniform(0.3, 0.8)
    t = np.clip((cv.yy - hz) / max(h - hz, 1), 0, 1) ** 0.6
    col = base * (1 - t[..., None]) + deep * t[..., None]
    waves = vnoise(rng, h, w, base=rng.uniform(4, 10), octaves=5, aniso=rng.uniform(4, 12))
    col = col * (1 + rng.uniform(0.02, 0.2) * waves[..., None])
    if sun is not None and rng.random() < 0.8:
        sx = sun[0]
        glit = np.exp(-((cv.xx - sx) / (rng.uniform(0.05, 0.25) * w)) ** 2) * smoothstep(0.2, 0.9, waves + 0.3)
        col += sun[2] * (rng.uniform(0.3, 1.2) * glit)[..., None]
    m = np.clip(cv.yy - hz + 0.5, 0, 1)
    cv.paint(m.astype(np.float32), col, LAND)


def draw_range(rng, cv, base, amp, haze, hor, sun_low, extent, bottom=None):
    """A ridge standing on row `base`, `amp` rows high at most, faded `haze` towards the horizon colour;
    land from the ridge down to `bottom` (the waterline: `base` itself, unless given)."""
    h, w = cv.h, cv.w
    style = rng.choice(['alpine', 'massif', 'plateau', 'rolling'], p=[0.35, 0.3, 0.15, 0.2])
    p = profile(rng, w, style)
    if extent < 1:                           # an island or a lone mountain: the ridge sinks into the sea at its ends
        c, half = rng.uniform(0, 1) * w, extent * w / 2
        env = np.clip(1 - (np.abs(np.arange(w) - c) / max(half, 1)) ** rng.uniform(1.5, 4), 0, 1)
        p = p * env ** rng.uniform(0.3, 1)
    top = base - amp * p - 1                 # rows; where top >= base there is no land
    bottom = base if bottom is None else bottom
    m = np.clip(cv.yy - top[None, :] + 0.5, 0, 1) * (cv.yy < bottom + 0.5)
    m *= (top[None, :] < base - 0.25)
    rock = jitter(rng, ROCK[rng.integers(len(ROCK))], 0.15)
    if sun_low and rng.random() < 0.6:
        rock = rock * rng.uniform(0.15, 0.5)       # against a low sun: a dark silhouette
    tex = vnoise(rng, h, w, base=rng.uniform(4, 14), octaves=5, aniso=rng.uniform(0.3, 1.5))
    col = rock * (1 + rng.uniform(0.1, 0.5) * tex[..., None])
    if rng.random() < 0.55:                  # snow on the upper parts
        depth = (cv.yy - top[None, :]) / max(amp, 1)
        sn = smoothstep(0.05, -0.05, depth - rng.uniform(0.1, 0.9) * (0.6 + 0.4 * tex)) * (p[None, :] > rng.uniform(0, 0.5))
        snow = jitter(rng, (0.92, 0.94, 0.98), 0.06) * rng.uniform(0.7, 1.05)
        col = col * (1 - sn[..., None]) + snow * sn[..., None]
    if rng.random() < 0.5:                   # mist low down
        mist = np.clip((cv.yy - (base - amp * rng.uniform(0.1, 0.5))) / max(amp * 0.4, 1), 0, 1) * rng.uniform(0.2, 0.7)
        hz2 = np.clip(haze + mist, 0, 1)[..., None]
    else:
        hz2 = haze
    col = col * (1 - hz2) + hor * hz2
    cv.paint(m.astype(np.float32), col, LAND)
    return top


def draw_ground(rng, cv, row):
    """Land close by along the bottom: grass, rock, snow."""
    h, w = cv.h, cv.w
    g = row - (h * rng.uniform(0.0, 0.08)) * profile(rng, w, rng.choice(['rolling', 'massif']))
    m = np.clip(cv.yy - g[None, :] + 0.5, 0, 1)
    c = jitter(rng, [(0.25, 0.35, 0.15), (0.4, 0.36, 0.25), (0.85, 0.87, 0.9), (0.3, 0.3, 0.28)][rng.integers(4)], 0.15)
    tex = vnoise(rng, h, w, base=rng.uniform(8, 24), octaves=4)
    cv.paint(m.astype(np.float32), c * (1 + 0.35 * tex[..., None]), LAND)
    return g


def draw_houses(rng, cv, ground, n, scale):
    h, w = cv.h, cv.w
    for _ in range(n):
        x0 = rng.uniform(0, w)
        bw = scale * w * rng.uniform(0.6, 1.6)
        bh = bw * rng.uniform(0.4, 0.8)
        gy = float(ground[int(np.clip(x0, 0, w - 1))]) + rng.uniform(0, 3)
        wall = jitter(rng, [(0.85, 0.85, 0.82), (0.7, 0.15, 0.1), (0.85, 0.7, 0.3), (0.3, 0.3, 0.3)][rng.integers(4)], 0.1)
        m = ((cv.xx > x0) & (cv.xx < x0 + bw) & (cv.yy > gy - bh) & (cv.yy < gy)).astype(np.float32)
        cv.paint(m, wall * rng.uniform(0.5, 1), NEAR)
        roof_h = bh * rng.uniform(0.3, 0.7)
        cx = x0 + bw / 2
        rm = ((cv.yy > gy - bh - roof_h * (1 - np.abs(cv.xx - cx) / (bw / 2 + 2))) & (cv.yy <= gy - bh + 1) &
              (np.abs(cv.xx - cx) < bw / 2 + 2)).astype(np.float32)
        cv.paint(rm, jitter(rng, (0.25, 0.2, 0.2), 0.3), NEAR)


def draw_trees(rng, cv, ground, n, hmax):
    h, w = cv.h, cv.w
    for _ in range(n):
        x0 = rng.uniform(-0.05, 1.05) * w
        gy = float(ground[int(np.clip(x0, 0, w - 1))]) + rng.uniform(0, 6)
        th = hmax * rng.uniform(0.3, 1)
        if rng.random() < 0.6:               # a spruce: a narrow cone, ragged
            half = th * rng.uniform(0.12, 0.25)
            rel = np.clip((gy - cv.yy) / th, 0, 1)
            edge = half * (1 - rel) * (0.8 + 0.4 * np.abs(np.sin(rel * rng.uniform(20, 40) + rng.uniform(0, 6))))
            m = ((np.abs(cv.xx - x0) < edge) & (cv.yy < gy) & (cv.yy > gy - th)).astype(np.float32)
            cv.paint(m, jitter(rng, (0.07, 0.13, 0.08), 0.3), NEAR)
        else:                                 # a birch: a pale trunk, thin branches
            tw = max(1.5, th * 0.03)
            m = ((np.abs(cv.xx - x0) < tw) & (cv.yy < gy) & (cv.yy > gy - th)).astype(np.float32)
            cv.paint(m, jitter(rng, (0.85, 0.83, 0.78), 0.1), NEAR)
            img = np.zeros((h, w), np.uint8)
            for _ in range(rng.integers(4, 14)):
                y1 = gy - th * rng.uniform(0.3, 1)
                ang = rng.uniform(-2.4, -0.7) if rng.random() < 0.5 else rng.uniform(-2.4, -0.7) * -1 - np.pi
                L = th * rng.uniform(0.1, 0.35)
                cv2.line(img, (int(x0), int(y1)), (int(x0 + L * np.cos(ang)), int(y1 + L * np.sin(ang))), 255,
                         max(1, int(tw * 0.5)), cv2.LINE_AA)
            cv.paint(img.astype(np.float32) / 255, jitter(rng, (0.4, 0.35, 0.3), 0.3), NEAR)


def heart(t):
    return 16 * np.sin(t) ** 3, -(13 * np.cos(t) - 5 * np.cos(2 * t) - 2 * np.cos(3 * t) - np.cos(4 * t))


def draw_window(rng, cv):
    """Window bars, the wall round them, a hanging lamp, curtains, things on the sill — all near."""
    h, w = cv.h, cv.w
    F = np.zeros((h, w), np.float32)
    t = rng.uniform(0.02, 0.13) * w
    nv = rng.choice([0, 1, 2, 3], p=[0.2, 0.4, 0.3, 0.1])
    nh = rng.choice([0, 1, 2], p=[0.35, 0.45, 0.2])
    if nv + nh == 0:
        nv = 1
    for _ in range(nv):
        x0 = rng.uniform(-0.05, 0.95) * w
        F[:, int(x0):int(x0 + t * rng.uniform(0.6, 1.4)) + 1] = 1
    for _ in range(nh):
        y0 = rng.uniform(0.05, 0.85) * h
        F[int(y0):int(y0 + t * rng.uniform(0.5, 1.5)) + 1, :] = 1
    for side in range(4):                     # the wall or frame round the glass
        if rng.random() < 0.3:
            k = int(rng.uniform(0.03, 0.25) * (w if side < 2 else h))
            if side == 0:
                F[:, :k] = 1
            elif side == 1:
                F[:, w - k:] = 1
            elif side == 2:
                F[:k, :] = 1
            else:
                F[h - k:, :] = 1
    # a little turned and leaning
    M = cv2.getRotationMatrix2D((w / 2, h / 2), rng.normal(0, 2.5), 1.0)
    M[0, 1] += rng.normal(0, 0.03)
    F = cv2.warpAffine(F, M, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    kind = rng.integers(4)
    base = jitter(rng, [(0.92, 0.92, 0.9), (0.45, 0.3, 0.18), (0.1, 0.1, 0.1), (0.55, 0.55, 0.56)][kind], 0.08)
    lightness = rng.uniform(0.15, 1.0)        # seen against the sky, a frame is often dark
    shade = 1 + 0.25 * vnoise(rng, h, w, base=2, octaves=3)
    col = base[None, None, :] * lightness * shade[..., None]
    blur = rng.uniform(0, 7)
    if blur > 0.5:
        F = cv2.GaussianBlur(F, (0, 0), blur)
    cv.paint(F, col, NEAR)
    if rng.random() < 0.4:                    # a lamp hanging in the window
        s = rng.uniform(0.06, 0.3) * w
        cx, cy = rng.uniform(0.1, 0.9) * w, rng.uniform(0.08, 0.7) * h
        L = np.zeros((h, w), np.uint8)
        cord = np.zeros((h, w), np.uint8)
        cv2.line(cord, (int(cx + rng.normal(0, 3)), 0), (int(cx), int(cy)), 255, max(1, int(rng.uniform(1, 3))), cv2.LINE_AA)
        shape = rng.integers(3)
        if shape == 0:
            tt = np.linspace(0, 2 * np.pi, 120)
            x, y = heart(tt)
            pts = np.stack([cx + x / 32 * s, cy + s * 0.45 + y / 32 * s], 1).astype(np.int32)
            cv2.fillPoly(L, [pts], 255, cv2.LINE_AA)
        elif shape == 1:
            cv2.circle(L, (int(cx), int(cy + s / 2)), int(s / 2), 255, -1, cv2.LINE_AA)
        else:
            pts = np.array([[cx - s * 0.15, cy], [cx + s * 0.15, cy], [cx + s / 2, cy + s * 0.6], [cx - s / 2, cy + s * 0.6]], np.int32)
            cv2.fillPoly(L, [pts], 255, cv2.LINE_AA)
        Lm = L.astype(np.float32) / 255
        Cm = cord.astype(np.float32) / 255
        lb = rng.uniform(0, 4)
        if lb > 0.5:
            Lm = cv2.GaussianBlur(Lm, (0, 0), lb)
            Cm = cv2.GaussianBlur(Cm, (0, 0), lb)
        cv.paint(Cm, jitter(rng, (0.1, 0.1, 0.1), 0.5), NEAR)
        lit = rng.random() < 0.4
        lc = jitter(rng, (1.0, 0.85, 0.5), 0.1) if lit else jitter(rng, ROCK[rng.integers(len(ROCK))], 0.3) * rng.uniform(0.3, 1.5)
        cv.paint(Lm, lc, NEAR)
        if lit:
            g = cv2.GaussianBlur(Lm, (0, 0), s * 0.4)
            cv.img += lc * (g * rng.uniform(0.3, 1.0))[..., None]
    if rng.random() < 0.15:                   # a curtain at one side
        cw = rng.uniform(0.05, 0.25) * w
        left = rng.random() < 0.5
        m = (cv.xx < cw) if left else (cv.xx > w - cw)
        folds = 0.75 + 0.25 * np.sin(cv.xx / rng.uniform(4, 12))
        cv.paint(m.astype(np.float32), jitter(rng, ROCK[rng.integers(len(ROCK))], 0.5)[None, None, :] * folds[..., None] * 2, NEAR)
    if rng.random() < 0.15:                   # pot plants on the sill
        P = np.zeros((h, w), np.uint8)
        for _ in range(rng.integers(5, 25)):
            cx, cy = rng.uniform(0, w), h - rng.uniform(0, 0.3) * h
            cv2.ellipse(P, (int(cx), int(cy)), (int(rng.uniform(4, 25)), int(rng.uniform(2, 10))), rng.uniform(0, 180), 0, 360, 255, -1, cv2.LINE_AA)
        cv.paint(cv2.GaussianBlur(P.astype(np.float32) / 255, (0, 0), rng.uniform(0.5, 3)), jitter(rng, (0.1, 0.25, 0.1), 0.4), NEAR)


def draw_railing(rng, cv):
    h, w = cv.h, cv.w
    R = np.zeros((h, w), np.uint8)
    y = int(rng.uniform(0.55, 0.95) * h)
    th = int(rng.uniform(3, 12))
    cv2.rectangle(R, (0, y), (w, y + th), 255, -1)
    step = rng.uniform(10, 40)
    for x in np.arange(rng.uniform(0, step), w, step):
        cv2.rectangle(R, (int(x), y), (int(x + th * 0.6), h), 255, -1)
    cv.paint(cv2.GaussianBlur(R.astype(np.float32) / 255, (0, 0), rng.uniform(0.3, 3)), jitter(rng, ROCK[rng.integers(len(ROCK))], 0.4), NEAR)


def draw_cables(rng, cv, hz):
    h, w = cv.h, cv.w
    C = np.zeros((h, w), np.uint8)
    for _ in range(rng.integers(1, 4)):
        y0, y1 = rng.uniform(0.05, 0.6) * h, rng.uniform(0.05, 0.6) * h
        sag = rng.uniform(0, 0.15) * h
        xs = np.linspace(-5, w + 5, 60)
        ys = y0 + (y1 - y0) * xs / w + sag * (1 - ((xs / w) * 2 - 1) ** 2)
        cv2.polylines(C, [np.stack([xs, ys], 1).astype(np.int32)], False, 255, int(rng.uniform(1, 3)), cv2.LINE_AA)
    cv.paint(C.astype(np.float32) / 255, jitter(rng, (0.12, 0.12, 0.12), 0.4), NEAR)


def glass(rng, cv):
    """What the glass adds: reflections of the room and its lights, dirt, a veil. Labels unchanged."""
    h, w = cv.h, cv.w
    R = np.zeros((h, w, 3), np.float32)
    for _ in range(rng.integers(2, 9)):       # bright patches: windows, screens, walls lit
        x0, y0 = rng.uniform(0, w), rng.uniform(0, h)
        cv2.rectangle(R, (int(x0), int(y0)), (int(x0 + rng.uniform(10, w)), int(y0 + rng.uniform(10, h / 2))),
                      jitter(rng, (0.8, 0.7, 0.55), 0.3).tolist(), -1)
    R = cv2.GaussianBlur(R, (0, 0), rng.uniform(3, 25))
    if rng.random() < 0.5:                    # a ball of fairy lights
        cx, cy, rad = rng.uniform(0, w), rng.uniform(0.2, 1) * h, rng.uniform(0.08, 0.25) * w
        for _ in range(rng.integers(30, 120)):
            a, r = rng.uniform(0, 2 * np.pi), rad * np.sqrt(rng.uniform(0, 1))
            cv2.circle(R, (int(cx + r * np.cos(a)), int(cy + r * np.sin(a))), int(rng.uniform(1, 5)),
                       jitter(rng, (1.0, 0.85, 0.4), 0.1).tolist(), -1, cv2.LINE_AA)
    a = rng.uniform(0.04, 0.4) * np.clip(0.5 + vnoise(rng, h, w, base=1.5, octaves=2) * 1.5, 0, 1)
    cv.img += R * a[..., None]
    if rng.random() < 0.4:                    # a veil: smudged or misty glass
        v = rng.uniform(0.03, 0.25) * np.clip(0.5 + vnoise(rng, h, w, base=2, octaves=3), 0, 1)
        cv.img = cv.img * (1 - v[..., None]) + jitter(rng, (0.8, 0.8, 0.8), 0.1) * v[..., None]
    if rng.random() < 0.3:                    # drops and dirt
        D = np.zeros((h, w), np.uint8)
        for _ in range(rng.integers(10, 80)):
            cv2.circle(D, (int(rng.uniform(0, w)), int(rng.uniform(0, h))), int(rng.uniform(1, 6)), 255, -1, cv2.LINE_AA)
        D = cv2.GaussianBlur(D.astype(np.float32) / 255, (0, 0), 1.5) * rng.uniform(0.1, 0.4)
        cv.img = cv.img * (1 - D[..., None]) + cv.img.mean((0, 1)) * D[..., None]


def camera(rng, img, lab, hz):
    """Roll, digital zoom, exposure, colour, blur, noise, vignetting (on the picture at its final size; hz: the horizon's row)."""
    h, w = img.shape[:2]
    roll = float(np.clip(rng.normal(0, 2.5), -8, 8))
    if abs(roll) > 0.3:
        M = cv2.getRotationMatrix2D((w / 2, h / 2), roll, 1.0)
        img = cv2.warpAffine(img, M, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
        lab = cv2.warpAffine(lab, M, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    if rng.random() < 0.3:                    # digital zoom: a part blown up, soft
        z = rng.uniform(1.2, 4)
        cw, ch = w / z, h / z
        x0 = rng.uniform(0, w - cw)
        y0 = float(np.clip(hz - ch * rng.uniform(0.25, 0.75), 0, h - ch))     # the horizon stays in view
        M = np.float32([[z, 0, -x0 * z], [0, z, -y0 * z]])
        img = cv2.warpAffine(img, M, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
        lab = cv2.warpAffine(lab, M, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    img = np.clip(img * rng.uniform(0.6, 1.7) * rng.uniform(0.9, 1.1, 3), 0, 1) ** rng.uniform(0.7, 1.4)
    if rng.random() < 0.5:
        img = cv2.GaussianBlur(img, (0, 0), rng.uniform(0.3, 1.2))
    if rng.random() < 0.4:
        yy, xx = np.mgrid[0:h, 0:w]
        r = np.hypot((xx - w / 2) / w, (yy - h / 2) / h)
        img = img * (1 - rng.uniform(0.1, 0.5) * r ** 2)[..., None]
    img = img + rng.normal(0, rng.uniform(0, 0.03), img.shape)
    img = np.clip(img, 0, 1)
    out = (img * 255 + 0.5).astype(np.uint8)
    if rng.random() < 0.8:
        ok, enc = cv2.imencode('.jpg', out[..., ::-1], [cv2.IMWRITE_JPEG_QUALITY, int(rng.uniform(35, 95))])
        out = cv2.imdecode(enc, cv2.IMREAD_COLOR)[..., ::-1]
    lab = np.clip(lab, 0, None)
    lab /= np.maximum(lab.sum(2, keepdims=True), 1e-6)
    return out, lab


def make(seed, H=352, W=160, kind='any'):
    """One picture (H×W×3 uint8, RGB) and its labels (H×W×3 uint8 fractions summing to 255).
    kind 'cloudy': clouds always (dark, sunlit, banks low over the ridges) and mountains always, clearly seen.
    (Clouds are sky, always: labelled near when in front of a mountain, they taught the model that any dark
    band on the horizon may be near. Either way, trained on these, the model lost far ridges at dusk — a thin
    dark range and a dark cloud bank look too much alike at 160 px — so models/sky-v1.bin was not trained on them.)"""
    rng = np.random.default_rng(seed)
    cloudy = kind == 'cloudy'
    S = 2
    h, w = H * S, W * S
    cv = Canvas(h, w)
    hz = rng.uniform(0.3, 0.72) * h
    hor, sun = draw_sky(rng, cv, hz, cloudy)
    sun_low = sun is not None and sun[1] > hz * 0.6
    sea = rng.random() < 0.6
    if sea:
        draw_sea(rng, cv, hz, hor, sun)
    n = rng.choice([0, 1, 2, 3, 4], p=[0.12, 0.3, 0.3, 0.18, 0.1])
    if (cloudy or not sea) and n == 0:
        n = 1
    tops = []
    for i in range(n):
        far = 1 - i / max(n, 1)
        base = hz + (0 if i == 0 or not sea else rng.uniform(0, 0.12) * h * (1 - far))
        amp = rng.uniform(0.02, 0.32) * h * (0.5 + 0.5 * far if rng.random() < 0.7 else 1)
        haze = np.clip(rng.uniform(0.35, 0.92) * far + rng.uniform(0, 0.25), 0, 0.97)
        if cloudy:
            haze = min(haze, rng.uniform(0.1, 0.6))
        extent = 1 if rng.random() < 0.5 else rng.uniform(0.15, 0.9)
        if sea:
            tops.append(draw_range(rng, cv, base, amp, haze, hor, sun_low, extent))
        else:                                # land all the way down; nearer ranges stand lower
            stand = hz + rng.uniform(0, 0.25) * h * (1 - far)
            tops.append(draw_range(rng, cv, stand, amp, haze, hor, sun_low, 1 if i == 0 else extent, bottom=h + 2))
    ground = None
    if rng.random() < 0.45:
        ground = draw_ground(rng, cv, rng.uniform(0.75, 1.0) * h + (0 if sea else 0))
    if ground is not None and rng.random() < 0.5:
        draw_houses(rng, cv, ground, rng.integers(1, 6), rng.uniform(0.03, 0.12))
    if ground is not None and rng.random() < 0.4:
        draw_trees(rng, cv, ground, rng.integers(1, 10), rng.uniform(0.1, 0.6) * h)
    if rng.random() < 0.12:
        draw_cables(rng, cv, hz)
    window = rng.random() < 0.55
    if window:
        draw_window(rng, cv)
        if rng.random() < 0.75:
            glass(rng, cv)
    if rng.random() < 0.12:
        draw_railing(rng, cv)
    img = cv2.resize(np.clip(cv.img, 0, 1.5), (W, H), interpolation=cv2.INTER_AREA)
    lab = cv2.resize(cv.lab, (W, H), interpolation=cv2.INTER_AREA)
    img, lab = camera(rng, img, lab, hz / S)
    return img, (lab * 255 + 0.5).astype(np.uint8)


if __name__ == '__main__':
    import sys
    import time
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 16
    out = sys.argv[2] if len(sys.argv) > 2 else 'scenes.jpg'
    kind = sys.argv[3] if len(sys.argv) > 3 else 'any'
    t = time.time()
    tiles = []
    for i in range(n):
        im, lb = make(1000 + i, kind=kind)
        tint = np.zeros_like(im)
        tint[..., 0] = lb[..., NEAR]
        tint[..., 1] = lb[..., LAND]
        tint[..., 2] = lb[..., SKY]
        tiles.append(np.vstack([im, tint]))
    print(f'{(time.time() - t) / n * 1000:.0f} ms a picture')
    rows = [np.hstack(tiles[i:i + 8]) for i in range(0, n, 8)]
    cv2.imwrite(out, np.vstack(rows)[..., ::-1], [cv2.IMWRITE_JPEG_QUALITY, 88])
