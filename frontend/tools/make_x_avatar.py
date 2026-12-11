# python3 make_x_avatar.py : the X avatar and banner mark, rebuilt from the vector pillar (logo-mark.svg geometry)
# instead of upscaling the source photo. Same look: pressed cream foil on sage teal leather paper, light from the top
# left, but with clean edges (no cyan fringe, no JPEG stair steps). Rendered at 4x and downsampled.
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.ndimage import gaussian_filter
import sys, os

OUT = sys.argv[1] if len(sys.argv) > 1 else "../../brand"
S = 4  # supersampling

def cubic(p0, p1, p2, p3, n=60):
    t = np.linspace(0, 1, n)[:, None]
    return ((1 - t) ** 3) * p0 + 3 * ((1 - t) ** 2) * t * p1 + 3 * (1 - t) * t * t * p2 + t ** 3 * p3

# logo-mark.svg, viewBox 298 x 359
def shapes():
    cap = [np.array([7, 7]), np.array([291, 7])]
    cap += list(cubic(np.array([291, 7]), np.array([276, 29]), np.array([251, 44]), np.array([225, 44])))
    cap += [np.array([73, 44])]
    cap += list(cubic(np.array([73, 44]), np.array([47, 44]), np.array([22, 29]), np.array([7, 7])))
    return [cap,
            [(46, 63), (250, 63), (250, 83), (46, 83)],
            [(58, 100), (99, 100), (99, 310), (58, 266)],
            [(128, 100), (168, 100), (168, 330), (148, 352), (128, 330)],
            [(197, 100), (238, 100), (238, 266), (197, 310)]]

def mask(size, scale, ox, oy):
    m = Image.new("L", (size[0] * S, size[1] * S), 0)
    d = ImageDraw.Draw(m)
    for poly in shapes():
        d.polygon([((x * scale + ox) * S, (y * scale + oy) * S) for x, y in poly], fill=255)
    return np.asarray(m.resize(size, Image.LANCZOS), dtype=np.float32) / 255

def grain(h, w, seed):
    r = np.random.default_rng(seed)
    g = sum(gaussian_filter(r.standard_normal((h, w)), s) * a for s, a in [(0.6, .5), (1.6, .9), (4, .7), (14, .5)])
    return g / g.std()

def render(w, h, logo_h, cx, cy, seed=4663):
    scale = logo_h / 359
    ox, oy = cx - 298 * scale / 2, cy - 359 * scale / 2
    m = mask((w, h), scale, ox, oy)
    g = grain(h, w, seed)
    # leather paper: sage teal with a soft vignette and a gentle light from the top left
    yy, xx = np.mgrid[0:h, 0:w] / max(w, h)
    base = np.array([150, 176, 172], np.float32)
    light = 1 + .10 * (1 - (xx + yy)) - .16 * ((xx - .5) ** 2 + (yy - .5) ** 2) * 2
    paper = base[None, None] * light[..., None] + g[..., None] * 8.5
    # pressed foil: height map from the mask; bevel lit from the top left
    hgt = gaussian_filter(m, 1.2 * w / 1000)
    gy, gx = np.gradient(hgt)
    shade = -(gx + gy) * 1.0 * (1000 / w) * 9
    foil = np.array([236, 228, 206], np.float32)[None, None] * (1 + g[..., None] * .034)
    img = paper * (1 - m[..., None]) + foil * m[..., None]
    # rim: a thin light edge on the lit side and a soft shadow on the far side, neutral (no cyan)
    edge = np.clip(shade, -1, 1)[..., None]
    img = img + np.where(edge > 0, edge * np.array([60, 58, 52]), edge * np.array([46, 52, 50]))
    # soft drop shadow under the foil
    sh = gaussian_filter(np.roll(np.roll(m, int(4 * w / 1000), 0), int(3 * w / 1000), 1), 3 * w / 1000) * (1 - m)
    img = img * (1 - sh[..., None] * .18)
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))

os.makedirs(OUT, exist_ok=True)
render(1000, 1000, 560, 500, 500).save(os.path.join(OUT, "x-avatar-1000.png"))
render(400, 400, 224, 200, 200).save(os.path.join(OUT, "x-avatar-400.png"))
render(1500, 500, 360, 750, 250, seed=930).save(os.path.join(OUT, "x-banner-1500x500.png"))
render(3000, 1000, 720, 1500, 500, seed=930).save(os.path.join(OUT, "x-banner-3000x1000.png"))
print("ok")
