"""Fit a photo to a supported generation ratio and undo that fit on both maps."""

import argparse
from math import ceil, gcd
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps


def publish(image, path, **options):
    # A cancelled worker must never leave a truncated result in the cache.
    temporary = path.with_name(".part-" + path.name)
    image.info.clear()
    image.save(temporary, **options)
    temporary.replace(path)


def check_size(image):
    # Match the editor's decoded-pixel budget before allocating any pixel buffers.
    w, h = image.size
    if max(w, h) > 8192 or w * h > 25_000_000 or min(w, h) < 32:
        raise ValueError("Check image dimensions (32–8192 px per side, up to 25 MP).")


def frame(size, aspect):
    """Return the padded size and exact original-content bounds in that frame."""
    w, h = size
    p, q = map(int, aspect.split(":"))
    if min(p, q) <= 0 or max(p, q) > 100 or max(p, q) > 8 * min(p, q):
        raise ValueError("Invalid prediction aspect ratio.")
    factor = gcd(p, q)
    p, q = p // factor, q // factor
    unit = min(ceil(max(w / p, h / q)), 2304 // max(p, q))
    width, height = p * unit, q * unit
    scale = min(1.0, width / w, height / h)
    cw, ch = round(w * scale), round(h * scale)
    if min(cw, ch) < 32:
        raise ValueError("Too little of this frame would contain the photograph.")
    x, y = (width - cw) // 2, (height - ch) // 2
    return (width, height), (x, y, x + cw, y + ch)


def source(folder, aspect):
    with Image.open(folder / "input.jpg", formats=["JPEG"]) as original:
        check_size(original)
        ImageOps.exif_transpose(original, in_place=True)
        photo = original.convert("RGB")
    (width, height), (x, y, right, bottom) = frame(photo.size, aspect)
    small = photo.resize((right - x, bottom - y), Image.Resampling.LANCZOS)
    pixels = np.pad(
        np.asarray(small),
        ((y, height - bottom), (x, width - right), (0, 0)),
        mode="edge",
    )
    publish(photo, folder / "photo.jpg", quality=97, subsampling=0)
    publish(Image.fromarray(pixels), folder / "source.jpg", quality=95, subsampling=0)


def align(folder, aspect, stage):
    with Image.open(folder / "photo.jpg", formats=["JPEG"]) as photo:
        check_size(photo)
        w, h = photo.size
    (width, height), (x, y, right, bottom) = frame((w, h), aspect)
    with Image.open(folder / "source.jpg", formats=["JPEG"]) as padded:
        if padded.size != (width, height):
            raise ValueError("The aspect ratio changed after preparing the source.")

    raw = folder / f"{stage}.raw.png"
    with Image.open(raw, formats=["PNG"]) as image:
        check_size(image)
        if image.is_animated or image.mode not in ("RGB", "RGBA", "P"):
            raise ValueError("Expected one color prediction.")
        if abs(image.width / image.height * height / width - 1) > 0.04:
            raise ValueError("The prediction framing does not match the source.")
        image.verify()
    with Image.open(raw, formats=["PNG"]) as image:
        # A model can round its output width and height independently. Apply
        # the same normalized source bounds even if the two PNG sizes differ.
        sx, sy = image.width / width, image.height / height
        crop = round(x * sx), round(y * sy), round(right * sx), round(bottom * sy)
        unpadded = image.crop(crop).convert("RGB")
    scale = 2400 / max(w, h)
    size = round(w * scale), round(h * scale)
    method = Image.Resampling.NEAREST if stage == "instances" else Image.Resampling.BILINEAR
    publish(unpadded.resize(size, method), folder / f"{stage}.png")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--aspect", required=True)
    parser.add_argument("--stage", choices=("source", "instances", "normals"), required=True)
    args = parser.parse_args()
    if args.stage == "source":
        source(args.output, args.aspect)
    else:
        align(args.output, args.aspect, args.stage)
