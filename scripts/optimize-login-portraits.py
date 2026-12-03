"""Rebuild only the compact login assets (requires Pillow). Original PNGs are kept."""
from pathlib import Path
import re

from PIL import Image, ImageOps

root = Path(__file__).resolve().parents[1]
markup = (root / "index.html").read_text(encoding="utf-8")
names = sorted(set(re.findall(r"/assets/login/([a-z0-9-]+)\.(?:png|webp)", markup)))
assets = root / "assets" / "login"
for name in names:
    with Image.open(assets / f"{name}.png") as original:
        image = ImageOps.exif_transpose(original).convert("RGBA" if "A" in original.getbands() else "RGB")
        image.thumbnail((512, 512), Image.Resampling.LANCZOS)
        target = assets / f"{name}.webp"
        image.save(target, "WEBP", quality=87, method=6)
        print(f"{target.name}: {image.width}x{image.height}, {target.stat().st_size} bytes")
