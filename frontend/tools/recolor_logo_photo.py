#!/usr/bin/env python3
"""X images from the embossed logo photo: keep its texture, emboss and shading, swap the palette to the hero's
(leather -> sage sky, gold -> cream). Luminance carries the texture; only the hue changes.

usage: python3 recolor_logo_photo.py brand/source/pillar-original.jpeg brand/
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

SAGE = np.array([149, 171, 167], np.float32) / 255
CREAM = np.array([244, 236, 211], np.float32) / 255

src = Image.open(sys.argv[1]).convert("RGB")
out = Path(sys.argv[2])
im = np.asarray(src, np.float32) / 255
lum = im @ np.array([0.299, 0.587, 0.114], np.float32)

# gold mask by hue, not brightness: gold (including its dark bronze bevel) is yellow-orange, the leather is deep red.
# Green relative to red separates them; a brightness threshold put the dark bevel on the leather side, where it
# came out as a pale rim along the curves.
ratio = im[..., 1] / (im[..., 0] + 1e-3)
raw = ((ratio > 0.42) & (im[..., 0] > 0.22)).astype(np.uint8) * 255
g = np.asarray(Image.fromarray(raw).filter(ImageFilter.MedianFilter(7)).filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(1.0)), np.float32) / 255

# leather: keep its relative light and dark (grain, vignette, emboss shadows) around the sage base
lea_ref = np.median(lum[g < 0.1])
f = np.clip(lum / lea_ref, 0, 3)[..., None] ** 0.55
# darker than the leather: scale the sage. Lighter: blend towards a warm neutral light instead of scaling the sage,
# which is what pushed the emboss highlights to light cyan.
LIGHT = np.array([0.90, 0.89, 0.84], np.float32)
leather = np.where(f <= 1, SAGE[None, None, :] * f, SAGE[None, None, :] + (LIGHT - SAGE)[None, None, :] * np.clip((f - 1) / 0.6, 0, 1))
# gold: same idea around cream, so the leather grain and top light stay visible on the mark
gold_ref = np.median(lum[g > 0.9])
metal = CREAM[None, None, :] * np.clip(lum / gold_ref, 0, 3)[..., None] ** 0.45

rgb = leather * (1 - g[..., None]) + metal * g[..., None]
img = Image.fromarray((np.clip(rgb, 0, 1) * 255).astype(np.uint8))

# avatar: square crop centred on the mark
cx, cy, half = 368, 550, int(__import__("os").environ.get("AVATAR_HALF", 240))   # smaller half = closer crop; 240 keeps the capital inside a circle
av = img.crop((cx - half, cy - half, cx + half, cy + half)).resize((1000, 1000), Image.LANCZOS)
av.save(out / "x-avatar-1000.png"); av.resize((400, 400), Image.LANCZOS).save(out / "x-avatar-400.png")
av.resize((600, 600), Image.LANCZOS).save(out / "x-avatar-600.jpg", quality=92)

# icon for square and rounded-square slots (token pages, launchpads, app icons): closer still; too tight for a circle
ih = int(__import__("os").environ.get("ICON_HALF", 215))
icon = img.crop((cx - ih, cy - ih, cx + ih, cy + ih)).resize((1000, 1000), Image.LANCZOS)
icon.save(out / "stockfoil-icon-1000.png"); icon.resize((512, 512), Image.LANCZOS).save(out / "stockfoil-icon-512.png")

# banner 1500 x 500: the real band through the mark in the middle, plain leather either side, cross-faded
band = img.crop((0, 300, 736, 800))                          # 736 x 500, mark centred
plain = img.crop((0, 830, 736, 1100)).resize((736, 500))      # leather below the mark, no logo
banner = Image.new("RGB", (1500, 500))
banner.paste(plain, (0, 0))                                   # plain leather everywhere first
banner.paste(plain.transpose(Image.FLIP_LEFT_RIGHT), (736, 0))
banner.paste(plain, (1472, 0))
fade = 70
ramp = np.ones((500, 736), np.float32)
ramp[:, :fade] = np.linspace(0, 1, fade)[None, :]
ramp[:, -fade:] = np.linspace(1, 0, fade)[None, :]
banner.paste(band, (382, 0), Image.fromarray((ramp * 255).astype(np.uint8)))
banner.save(out / "x-banner-1500x500.png")
print("wrote x-avatar-1000.png stockfoil-icon-1000.png x-banner-1500x500.png")
