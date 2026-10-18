"""Thumbnail worker for archivetuna photos view.
Reads lines "<size>\t<src>\t<dst>" on stdin, writes a JPEG preview to dst
(originals are only opened read-only) and prints "ok\t<dst>" or "err\t<dst>\t<msg>".
"""
import sys
from pathlib import Path
from PIL import Image, ImageOps
try:
    import pillow_heif
    pillow_heif.register_heif_opener()
except Exception:
    pass

for line in sys.stdin:
    parts = line.rstrip("\n").split("\t")
    if len(parts) != 3:
        continue
    size, src, dst = parts
    try:
        with Image.open(src) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((int(size), int(size)))
            Path(dst).parent.mkdir(parents=True, exist_ok=True)
            tmp = dst + ".tmp"
            im.save(tmp, "JPEG", quality=82)
            Path(tmp).replace(dst)
        print("ok\t" + dst, flush=True)
    except Exception as e:
        print("err\t" + dst + "\t" + str(e)[:200].replace("\n", " "), flush=True)
