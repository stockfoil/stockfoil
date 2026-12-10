#!/usr/bin/env python3
"""Colour-grade a cloud photo into the hero palette and give it room above.

Source photo: "Cumulus clouds in Russia" by Dmitry Makeev, CC BY-SA 4.0
https://commons.wikimedia.org/wiki/File:Cumulus_clouds_in_Russia._img_065.jpg
The graded and character-baked result is a derivative and is shared under CC BY-SA 4.0 too.

usage: python3 grade_clouds.py photo.jpg out.png
"""
import sys
import numpy as np
from PIL import Image, ImageFilter

src = np.asarray(Image.open(sys.argv[1]).convert("RGB"), np.float32) / 255
H0, W = src.shape[:2]

# cloud mask: sky is saturated blue, cloud is close to grey/white
mx, mn = src.max(2), src.min(2)
sat = (mx - mn) / np.maximum(mx, 1e-3)
lum = src @ np.array([0.299, 0.587, 0.114], np.float32)
cloud = np.clip((0.42 - sat) / 0.22, 0, 1) * np.clip((lum - 0.30) / 0.2, 0, 1)
cloud = np.asarray(Image.fromarray((cloud * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.5)), np.float32) / 255

# gradient map for the cloud: teal shadow -> warm tan -> sunlit cream
stops = np.array([0.0, 0.28, 0.52, 0.76, 1.0], np.float32)
cols = np.array([[106, 136, 133], [152, 170, 158], [214, 200, 158], [239, 227, 190], [252, 247, 231]], np.float32) / 255
l = np.clip((lum - 0.40) / 0.56, 0, 1) ** 0.85
l = np.clip(l + (1 - cloud) * 0.45, 0, 1)  # soft edges stay light instead of drawing a dark rim
graded = np.stack([np.interp(l, stops, cols[:, c]) for c in range(3)], -1)

# sky: sage-teal, a touch lighter toward the horizon
yy = (np.arange(H0, dtype=np.float32) / H0)[:, None, None]
sky = np.array([150, 171, 167], np.float32) / 255 * (1 - yy) + np.array([166, 186, 181], np.float32) / 255 * yy
sky = np.broadcast_to(sky, (H0, W, 3))
img = sky * (1 - cloud[..., None]) + graded * cloud[..., None]

# room above: plain sky so the clouds start about 45% down, then crop to the hero's shape (~1.36:1)
pad = 620
top = np.linspace(np.array([146, 168, 164]) / 255, np.array([150, 171, 167]) / 255, pad, dtype=np.float32)[:, None, :]
img = np.concatenate([np.broadcast_to(top, (pad, W, 3)), img], 0)
H = round(W / 1.36)
img = img[:H]
Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)).save(sys.argv[2])
print("graded", W, "x", H)
