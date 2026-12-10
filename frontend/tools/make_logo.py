#!/usr/bin/env python3
"""Stockfoil mark: the column logo (used with the owner's permission), redrawn as clean vectors from
brand/source/pillar-original.jpeg so it stays sharp at any size.
Writes the master SVG, web + favicon versions (black, transparent), a gold HD version, and X images in the hero palette.

usage: python3 make_logo.py <frontend dir> <brand dir>
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

# Geometry measured on the 736 x 1104 source, shifted so the mark sits in a 300 x 360 box.
OX, OY = 220, 370
CAPITAL = "M7,7 L291,7 C276,29 251,44 225,44 L73,44 C47,44 22,29 7,7 Z"   # flat top, bowl underside
ABACUS = "M46,63 L250,63 L250,83 L46,83 Z"
SHAFT_L = "M58,100 L99,100 L99,310 L58,266 Z"                             # cut toward the centre
SHAFT_M = "M128,100 L168,100 L168,330 L148,352 L128,330 Z"                 # pointed
SHAFT_R = "M197,100 L238,100 L238,266 L197,310 Z"
PATHS = [CAPITAL, ABACUS, SHAFT_L, SHAFT_M, SHAFT_R]
W, H = 298, 359


def svg(fill="currentColor", extra=""):
    body = "".join(f'<path d="{p}"/>' for p in PATHS)
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" fill="{fill}">{extra}{body}</svg>\n'


def square_svg(fill, extra=""):
    # square artboard for favicons: mark centred with a little air
    s = H + 40
    body = "".join(f'<path d="{p}"/>' for p in PATHS)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {s} {s}" fill="{fill}">{extra}'
            f'<g transform="translate({(s - W) / 2},{(s - H) / 2})">{body}</g></svg>\n')


def polygon(path, k, ox, oy):
    """Flatten an M/L/C path into points (cubic curves sampled)."""
    import re
    tok = re.findall(r"[MLCZ]|-?\d+(?:\.\d+)?", path)
    pts, i, cur = [], 0, (0.0, 0.0)
    while i < len(tok):
        t = tok[i]
        if t in ("M", "L"):
            cur = (float(tok[i + 1]), float(tok[i + 2])); pts.append(cur); i += 3
        elif t == "C":
            c1 = (float(tok[i + 1]), float(tok[i + 2])); c2 = (float(tok[i + 3]), float(tok[i + 4])); e = (float(tok[i + 5]), float(tok[i + 6]))
            for n in range(1, 25):
                u = n / 24
                x = (1 - u) ** 3 * cur[0] + 3 * (1 - u) ** 2 * u * c1[0] + 3 * (1 - u) * u * u * c2[0] + u ** 3 * e[0]
                y = (1 - u) ** 3 * cur[1] + 3 * (1 - u) ** 2 * u * c1[1] + 3 * (1 - u) * u * u * c2[1] + u ** 3 * e[1]
                pts.append((x, y))
            cur = e; i += 7
        elif t == "Z":
            i += 1
        else:
            i += 1
    return [(ox + x * k, oy + y * k) for x, y in pts]


def raster(size, fg, bg=None, scale=0.8, texture=False, gradient=None):
    ss = 4; S = size * ss
    img = Image.new("RGBA", (S, S), bg or (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if texture:  # faint sky lines like the hero's ASCII layer
        for y in range(0, S, max(ss * 6, S // 70)):
            d.line([(0, y), (S, y)], fill=(255, 255, 255, 22), width=max(1, ss))
    k = S * scale / H
    ox, oy = (S - W * k) / 2, (S - H * k) / 2
    mask = Image.new("L", (S, S), 0)
    md = ImageDraw.Draw(mask)
    for p in PATHS:
        md.polygon(polygon(p, k, ox, oy), fill=255)
    if gradient:  # top-lit metal, like the embossed original
        top, bottom = gradient
        grad = Image.new("RGBA", (1, S))
        for y in range(S):
            t = y / S
            grad.putpixel((0, y), tuple(int(top[c] * (1 - t) + bottom[c] * t) for c in range(3)) + (255,))
        layer = grad.resize((S, S))
    else:
        layer = Image.new("RGBA", (S, S), fg)
    img.paste(layer, (0, 0), mask)
    return img.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    web, brand = Path(sys.argv[1]), Path(sys.argv[2])
    brand.mkdir(parents=True, exist_ok=True)
    (web / "assets").mkdir(exist_ok=True)
    for old in brand.glob("stockfoil-mark*"):
        old.unlink()

    (brand / "stockfoil-mark.svg").write_text(svg())                       # master vector, takes CSS colour
    (brand / "stockfoil-mark-black.svg").write_text(svg("#111111"))
    (brand / "stockfoil-mark-gold.svg").write_text(svg("url(#g)", '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e2b25c"/><stop offset="1" stop-color="#b07a2a"/></linearGradient></defs>'))
    (web / "assets" / "logo-mark.svg").write_text(svg("#111111"))
    # favicon: black on transparent, flips to cream when the browser chrome is dark so it never disappears
    (web / "favicon.svg").write_text(square_svg("#111111", "<style>@media (prefers-color-scheme: dark){svg{fill:#f4ecd3}}</style>"))

    black = (17, 17, 17, 255)
    raster(2048, black).save(brand / "stockfoil-mark-black-2048.png")
    raster(512, black).save(brand / "stockfoil-mark-black-512.png")
    raster(2048, None, gradient=((226, 178, 92), (176, 122, 42))).save(brand / "stockfoil-mark-gold-2048.png")
    raster(180, black, scale=0.84).save(web / "apple-touch-icon.png")
    raster(32, black, scale=0.92).save(web / "favicon-32.png")

    # X: hero palette. Sage sky, cream mark, faint sky lines.
    sage, cream = (149, 171, 167, 255), (244, 236, 211, 255)
    raster(1000, cream, sage, scale=0.56, texture=True).convert("RGB").save(brand / "x-avatar-1000.png")
    banner = Image.new("RGBA", (1500, 500), sage)
    d = ImageDraw.Draw(banner)
    for y in range(0, 500, 9):
        d.line([(0, y), (1500, y)], fill=(255, 255, 255, 20), width=1)
    banner.alpha_composite(raster(300, cream, scale=0.92), (600, 100))
    banner.convert("RGB").save(brand / "x-banner-1500x500.png")
    print("wrote", *sorted(p.name for p in brand.iterdir() if p.is_file()))
