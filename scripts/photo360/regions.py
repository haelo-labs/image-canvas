"""Find freestanding subject groups from color-coded instance labels alone."""

from dataclasses import dataclass

import cv2 as cv
import numpy as np


def cluster(rgb):
    # Quantize to RGB555. Collect high-support modes before assigning edge colors.
    code = (rgb >> 3).astype(np.int32) @ np.array([1024, 32, 1], np.int32)
    count = np.bincount(code.ravel(), minlength=32768)
    coords = np.array(np.unravel_index(np.arange(len(count)), (32, 32, 32)), np.int32).T
    dist = np.sum(coords**2, axis=1)
    modes = [0]
    palette = np.zeros(32768, np.int32)
    for k in np.argsort(-count):
        if count[k] < max(24, code.size / 18000) or len(modes) >= 240:
            break
        if dist[k] < 14:
            continue
        d = np.sum((coords - coords[k]) ** 2, axis=1)
        palette[d < dist] = len(modes)
        modes.append(k)
        dist = np.minimum(dist, d)
    labels = palette[code]
    # Replace isolated JPEG-like edge colors by their nearest confident neighbor.
    suspect = (dist[code] > 4).astype(np.uint8)
    if suspect.all():
        raise ValueError("No solid-color regions in the instance prediction")
    if suspect.any():
        _, owner = cv.distanceTransformWithLabels(
            suspect, cv.DIST_L2, 5, labelType=cv.DIST_LABEL_PIXEL
        )
        labels = labels[suspect == 0][owner - 1]
    return labels.astype(np.int32)


@dataclass
class Region:
    key: int
    left: int
    top: int
    right: int
    bottom: int
    area: int

    @property
    def width(self):
        return self.right - self.left

    @property
    def height(self):
        return self.bottom - self.top

    @property
    def center(self):
        return ((self.left + self.right) / 2, (self.top + self.bottom) / 2)


def regions(labels):
    out = []
    for key in range(1, labels.max() + 1):
        mask = (labels == key).astype("uint8")
        if cv.countNonZero(mask) < labels.size * 0.00025:
            continue
        _n, _blobs, stats, _ = cv.connectedComponentsWithStats(mask, connectivity=8)
        keep = np.where(stats[1:, 4] > max(18, stats[1:, 4].max() * 0.002))[0] + 1
        if not len(keep):
            continue
        parts = stats[keep]
        x, y = parts[:, :2].min(axis=0)
        r, b = (parts[:, :2] + parts[:, 2:4]).max(axis=0)
        out.append(Region(key, int(x), int(y), int(r), int(b), int(parts[:, 4].sum())))
    return out


def spatially_separate(labels):
    # The same palette entry can be reused for distant regions. Link nearby
    # disconnected pieces, then recover the original undilated contours.
    h, w = labels.shape
    scale = min(1.0, 640 / max(h, w))
    sw, sh = round(w * scale), round(h * scale)
    out = np.zeros_like(labels)
    n = 0
    for v in range(1, labels.max() + 1):
        ids = np.where(labels == v)
        if len(ids[0]) < labels.size * 0.00006:
            continue
        y = (ids[0] * sh) // h
        x = (ids[1] * sw) // w
        small = np.zeros((sh, sw), np.uint8)
        small[y, x] = 1
        _, near = cv.connectedComponents(cv.dilate(small, np.ones((21, 21), np.uint8)))
        group = near[y, x]
        counts = np.bincount(group)
        lut = np.zeros(len(counts), np.int32)
        for k in np.flatnonzero(counts > labels.size * 0.00006):
            n += 1
            lut[k] = n
        out[ids] = lut[group]
    return out


def subjects(labels, max_groups=6):
    h, w = labels.shape
    # Look for grounded, compact segments in front of the upper backdrop.
    # Require support near the lower part of the frame. Exclude thin linear
    # features spanning the image and cropped pieces from the anchor set.
    visible = [
        r
        for r in regions(labels)
        if r.bottom > 0.58 * h
        and r.top > 0.045 * h
        and r.area > labels.size * 0.00055
        and r.width < 0.87 * w
        and r.height < 0.92 * h
        and r.area > 0.045 * r.width * r.height
    ]
    anchors = [
        r
        for r in visible
        if r.area > labels.size * 0.003
        and r.top < h * 0.54
        and r.height > h * 0.095
        and r.area > 0.20 * r.width * r.height
        and r.width < r.height * 1.6
    ]
    anchors.sort(key=lambda r: r.area * (0.2 if clipped(r, w) else 1), reverse=True)
    if not anchors:
        # A low composition can have several equally valid foreground items
        # entirely below the centerline. Keep independent horizontal spans.
        for r in sorted(visible, key=lambda r: r.area, reverse=True):
            if anchors and (r.area < 0.003 * labels.size or r.height < h * 0.06):
                continue
            if all(min(a.right, r.right) - max(a.left, r.left) < 0.1 * min(a.width, r.width)
                   for a in anchors):
                anchors.append(r)
    groups = [[a] for a in anchors]
    # Attach a lower support to the best overlapping subject using contact
    # and relative horizontal alignment, never palette IDs or categories.
    for r in sorted(visible, key=lambda a: a.area, reverse=True):
        if r in anchors:
            continue
        scores = []
        near = cv.dilate((labels == r.key).astype(np.uint8), np.ones((11, 11), np.uint8))
        hits = np.bincount(labels[near > 0], minlength=labels.max() + 1)
        for a in anchors:
            x, y = a.center
            overlap = max(0, min(a.right, r.right) - max(a.left, r.left)) / max(a.width, r.width)
            dx = abs(x - r.center[0]) / max(a.width, r.width)
            dy = (r.center[1] - y) / a.height
            valid = dx < 0.64 and -0.08 < dy < 1 and a.bottom > r.top - h * 0.032
            scores.append(
                overlap - 0.9 * dx + min(0.45, hits[a.key] / max(1, r.width * 8)) if valid else -1
            )
        if (
            scores
            and max(scores) > 0.02
            and (not clipped(r, w) or clipped(anchors[int(np.argmax(scores))], w))
        ):
            groups[int(np.argmax(scores))].append(r)
    foreground = np.isin(labels, [r.key for r in visible])
    return [[r.key for r in g] for g in groups[:max_groups]], foreground


def clipped(r, w):
    return r.left <= 2 or r.right >= w - 2


def references(rgb, labels, groups, size=448):
    # Each independent foreground crop is an identity reference for one row.
    crops = []
    for group in groups:
        mask = np.isin(labels, group)
        x, y, w, h = cv.boundingRect(mask.astype("uint8"))
        scale = (size * 0.89) / max(w, h)
        cropped = rgb[y : y + h, x : x + w].copy()
        cropped[~mask[y : y + h, x : x + w]] = 211
        resized = cv.resize(
            cropped,
            (max(1, int(w * scale)), max(1, int(h * scale))),
            interpolation=cv.INTER_AREA if scale < 1 else cv.INTER_LANCZOS4,
        )
        crop = np.full((size, size, 3), 211, dtype=np.uint8)
        sy, sx = resized.shape[:2]
        ty, tx = (size - sy) // 2, (size - sx) // 2
        crop[ty : ty + sy, tx : tx + sx] = resized
        crops.append(crop)
    return np.vstack(crops)
