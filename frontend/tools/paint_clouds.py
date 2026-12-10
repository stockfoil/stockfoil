#!/usr/bin/env python3
"""Procedural painted cumulus bank: sage-teal sky, warm cream sunlit tops, cool teal shadows underneath.
Cauliflower model: a ridge line across the frame, many billows along it, lit from above.
usage: python3 paint_clouds.py out.png [width] [seed]
"""
import sys
import numpy as np
from PIL import Image, ImageFilter

W = int(sys.argv[2]) if len(sys.argv) > 2 else 2400
SEED = int(sys.argv[3]) if len(sys.argv) > 3 else 11
H = round(W * 999 / 1575)
rng = np.random.default_rng(SEED)
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)


def noise2(scale, octaves, seed):
    r = np.random.default_rng(seed)
    out = np.zeros((H, W), np.float32); amp = 1.0; tot = 0.0
    for o in range(octaves):
        s = scale / (2 ** o)
        gh, gw = int(H / s) + 3, int(W / s) + 3
        g = Image.fromarray((r.random((gh, gw)) * 255).astype(np.uint8)).resize((int(gw * s), int(gh * s)), Image.BICUBIC)
        out += amp * (np.asarray(g, np.float32)[:H, :W] / 255); tot += amp; amp *= 0.5
    return out / tot


def ridge(n, base, amp, seed):
    r = np.random.default_rng(seed)
    k = np.linspace(0, 1, n)
    y = np.zeros(n)
    for f, a in [(2, 1.0), (5, 0.5), (11, 0.25), (23, 0.12)]:
        y += a * np.sin(2 * np.pi * (f * k + r.random())) * r.uniform(0.6, 1.0)
    return base + amp * y / 1.9


dens = np.zeros((H, W), np.float32)
top = np.full((H, W), 1e9, np.float32)  # y of the nearest billow top above, for shading
layers = [  # (ridge base as fraction of H, amplitude, billow radius range, count)
    (0.80, 0.10, (0.045, 0.09), 70),
    (0.66, 0.12, (0.03, 0.065), 85),
    (0.56, 0.09, (0.02, 0.045), 60),
]
for li, (base, amp, (r0, r1), count) in enumerate(layers):
    xs = np.sort(rng.uniform(-0.05, 1.05, count))
    line = ridge(400, base, amp, SEED + li)
    for x in xs:
        if li == 2 and rng.random() < 0.55:
            continue  # the far layer only peeks through
        ry = line[int(np.clip(x, 0, 0.999) * 399)]
        r = rng.uniform(r0, r1) * W
        cx, cy = x * W, ry * H + rng.normal(0, r * 0.25)
        for _ in range(3):  # each billow is a small cluster
            bx, by, br = cx + rng.normal(0, r * 0.35), cy + rng.normal(0, r * 0.2), r * rng.uniform(0.55, 0.9)
            d2 = ((xx - bx) / br) ** 2 + ((yy - by) / (br * 0.85)) ** 2
            m = np.clip(1 - d2, 0, None)
            dens += m ** 1.6
            top = np.where(m > 0, np.minimum(top, by - br * 0.85), top)
        # body fills down to the bottom of the frame
        dens += np.clip((yy - cy) / (H * 0.12), 0, 1) * np.exp(-((xx - cx) / (r * 1.4)) ** 2) * 0.8

dens += (noise2(W / 22, 5, 5) - 0.5) * 0.5
cloud = np.clip((dens - 0.42) / 0.16, 0, 1)

# light from above-left: brighter where density falls off toward the light; darker the deeper below a top
grad = dens - np.roll(np.roll(dens, 10, axis=0), 7, axis=1)
depth = np.clip((yy - top) / (H * 0.16), 0, 1)
light = np.clip(0.62 + grad * 1.4 - depth * 0.55 + (noise2(W / 70, 4, 8) - 0.5) * 0.3, 0, 1)

sky_top, sky_low = np.array([150, 171, 167], np.float32), np.array([168, 188, 182], np.float32)
deep, mid, hi = np.array([104, 133, 131], np.float32), np.array([205, 192, 150], np.float32), np.array([248, 240, 214], np.float32)
t = (yy / H)[..., None]
sky = sky_top * (1 - t) + sky_low * t
L = light[..., None]
body = np.where(L < 0.5, deep * (1 - L * 2) + mid * (L * 2), mid * (1 - (L - 0.5) * 2) + hi * ((L - 0.5) * 2))
c = cloud[..., None]
img = sky * (1 - c) + body * c
Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.0)).save(sys.argv[1])
print("painted", W, "x", H)
