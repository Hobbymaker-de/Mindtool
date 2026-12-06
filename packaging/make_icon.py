"""Erzeugt das App-Symbol (icon.png, icon.icns, icon.ico). Benötigt Pillow.

Nur nötig, wenn das Symbol geändert werden soll – die fertigen Dateien liegen im Repository.
"""
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
S = 1024


def draw() -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    # Hintergrund: abgerundetes Quadrat mit Farbverlauf
    grad = Image.new("RGBA", (S, S))
    top, bottom = (150, 120, 245), (88, 64, 196)
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        t = y / (S - 1)
        gd.line([(0, y), (S, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)) + (255,))
    mask = Image.new("L", (S, S), 0)
    m = 100  # Rand wie bei macOS-Symbolen
    ImageDraw.Draw(mask).rounded_rectangle([m, m, S - m, S - m], radius=185, fill=255)
    img.paste(grad, (0, 0), mask)

    d = ImageDraw.Draw(img)
    # Notizblatt
    x0, y0, x1, y1 = 285, 235, 739, 790
    d.rounded_rectangle([x0 + 14, y0 + 22, x1 + 14, y1 + 22], radius=48, fill=(40, 24, 110, 90))
    d.rounded_rectangle([x0, y0, x1, y1], radius=48, fill=(252, 251, 255, 255))
    ink = (112, 93, 207, 255)
    for i, w in enumerate((300, 340, 220)):
        y = 345 + i * 78
        d.rounded_rectangle([x0 + 62, y, x0 + 62 + w, y + 30], radius=15, fill=(200, 192, 240, 255))
    # Hashtag
    cx, cy, L, W = 560, 650, 170, 34
    for dx in (-38, 38):
        d.line([(cx + dx + 22, cy - L / 2), (cx + dx - 22, cy + L / 2)], fill=ink, width=W)
    for dy in (-36, 36):
        d.line([(cx - L / 2, cy + dy), (cx + L / 2, cy + dy)], fill=ink, width=W)
    return img


if __name__ == "__main__":
    im = draw()
    im.save(HERE / "icon.png")
    im.save(HERE / "icon.icns")
    im.save(HERE / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("Symbol erzeugt:", HERE)
