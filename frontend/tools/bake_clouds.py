#!/usr/bin/env python3
"""Turn a cloud painting into the hero's character-textured sky, plus the ASCII grid for the overlay layer.

usage: python3 bake_clouds.py painting.png ../assets
writes: clouds.webp (1600w), clouds@2x.webp (3200w), ascii-grid.txt
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageEnhance

RAMP = " .:-=+*#%@"
FONT = "/System/Library/Fonts/Menlo.ttc"


def bake(src: Image.Image, width: int, cell_w: float) -> Image.Image:
    h = round(src.height * width / src.width)
    img = src.convert("RGB").resize((width, h), Image.LANCZOS)
    cw, ch = cell_w, cell_w * 1.18
    cols, rows = int(width / cw) + 1, int(h / ch) + 1
    # cell colours: average of each cell, lightly posterised for the pixel look
    small = img.resize((cols, rows), Image.BOX)
    small = ImageEnhance.Contrast(small).enhance(1.12)
    out = small.resize((round(cols * cw), round(rows * ch)), Image.NEAREST).crop((0, 0, width, h))
    draw = ImageDraw.Draw(out, "RGBA")
    font = ImageFont.truetype(FONT, max(6, round(ch * 0.92)))
    px = small.load()
    for j in range(rows):
        for i in range(cols):
            r, g, b = px[i, j]
            lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
            ch_ = RAMP[min(len(RAMP) - 1, int(lum * len(RAMP)))]
            if ch_ == " ":
                continue
            # glyphs a touch lighter on lit cells, a touch darker in shadow: texture, not noise
            k = 1.16 if lum > 0.62 else 0.84
            col = (min(255, int(r * k)), min(255, int(g * k)), min(255, int(b * k)), 190)
            draw.text((i * cw, j * ch - ch * 0.12), ch_, font=font, fill=col)
    return out


def grid(src: Image.Image, cols=293, rows=93, seed=4) -> str:
    """The overlay is a sky texture, not a picture: long runs of '=' with drifting patches of '#', '+', '@'
    and sparse '.', denser toward the top (the layer is flipped and fades out downward in the page)."""
    import random
    rnd = random.Random(seed)
    # low-frequency patch field from a tiny random image, upscaled smoothly
    field = Image.new("L", (12, 5))
    field.putdata([rnd.randint(0, 255) for _ in range(60)])
    field = field.resize((cols, rows), Image.BICUBIC)
    p = field.load()
    lines = []
    for j in range(rows):
        line = []
        for i in range(cols):
            v = p[i, j] / 255 + rnd.uniform(-0.12, 0.12)
            if v > 0.80: c = "@" if rnd.random() < 0.35 else "#"
            elif v > 0.62: c = "#" if rnd.random() < 0.75 else "+"
            elif v > 0.55: c = "+"
            elif rnd.random() < 0.05: c = "."
            elif rnd.random() < 0.006: c = " "
            else: c = "="
            line.append(c)
        lines.append("".join(line))
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    src = Image.open(sys.argv[1])
    out = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    bake(src, 1600, 6.6).save(out / "clouds.webp", quality=82, method=6)
    bake(src, 3200, 13.2).save(out / "clouds@2x.webp", quality=80, method=6)
    (out / "ascii-grid.txt").write_text(grid(src))
    print("baked", *(f.name for f in sorted(out.iterdir())))
