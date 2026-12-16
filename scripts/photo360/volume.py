"""Build closed solids from approximately orthographic, quarter-turn RGB views.

Coordinates are local, centered horizontally, grounded at y=0, height=1.
Input cameras look from +Z, -X, -Z, +X respectively.
"""

import itertools
from dataclasses import dataclass

import cv2 as cv
import numpy as np
import trimesh
from scipy import ndimage as ndi
from skimage.measure import marching_cubes


@dataclass
class View:
    rgb: np.ndarray
    alpha: np.ndarray

    def crop(self):
        x, y, w, h = cv.boundingRect((self.alpha > 0.5).astype("uint8"))
        return View(self.rgb[y : y + h, x : x + w], self.alpha[y : y + h, x : x + w])


KEY_COLORS = ("red (#FF0000)", "green (#00FF00)", "blue (#0000FF)")


def choose_key(guide):
    """Choose one shared screen, protecting even small subjects in the strip."""
    rows = guide.reshape(-1, guide.shape[1] ** 2, 3).astype(np.int16)
    cost = {}
    for c in (1, 2, 0):
        rival = np.maximum(rows[..., (c + 1) % 3], rows[..., (c + 2) % 3])
        excess = rows[..., c] - rival
        cost[c] = np.mean(excess > 21, axis=1).max() + np.mean(excess > 60)
    return KEY_COLORS[min(cost, key=cost.get)]


def screen_channel(image):
    # Inspect the actual output margin. An image generator can ignore the
    # requested screen color, and older cached guides did not record it.
    h, w = image.shape[:2]
    d = max(1, min(h, w) // 64)
    border = np.concatenate([a.reshape(-1, 3) for a in
                             (image[:d], image[-d:], image[:, :d], image[:, -d:])])
    rgb = np.median(border, axis=0)
    if np.diff(np.sort(rgb))[-1] < 106:
        raise ValueError("Expected a solid red, green or blue sheet margin")
    return int(np.argmax(rgb))


def split_grid(image, rows, columns=4):
    # Recover small grid offsets from gaps along the row/column projections.
    c = screen_channel(image)
    a, b = (c + 1) % 3, (c + 2) % 3
    key = image[..., c].astype(np.float32) - np.maximum(image[..., a], image[..., b])
    alpha = np.clip((106 - key) / 78, 0, 1)

    def cuts(signal, n):
        dim = len(signal)
        step = dim / n
        index = np.arange(dim)
        s = ndi.gaussian_filter1d(signal, max(1, step * 0.006))
        t = [0]
        for j in range(1, n):
            score = s + 0.18 * ((index - j * step) / step) ** 2
            score[np.abs(index - j * step) > 0.4 * step] = np.inf
            t.append(int(np.argmin(score)))
        return t + [dim]

    ys = cuts(alpha.mean(axis=1), rows)
    result = []
    for y, Y in itertools.pairwise(ys):
        xs = cuts(alpha[y:Y].mean(axis=0), columns)
        row = []
        for x, X in itertools.pairwise(xs):
            rgb = image[y:Y, x:X].copy()
            mask = alpha[y:Y, x:X].copy()
            # Remove isolated noise and suppress key-colour fringes before
            # extending valid pixels across the silhouette for texture lookup.
            n, labels, stats, _ = cv.connectedComponentsWithStats((mask > 0.5).astype("uint8"), 8)
            if n < 2 or stats[1:, 4].max() < mask.size * 0.025 or mask.mean() > 0.91:
                raise ValueError("Missing orthographic view or invalid chroma background")
            mask[stats[labels, 4] < max(16, mask.size * 0.0001)] = 0
            rgb[:, :, c] = np.minimum(
                rgb[:, :, c], np.maximum(rgb[:, :, a], rgb[:, :, b]).astype(int) + 12
            )
            bad = ((mask < 0.85) | (key[y:Y, x:X] > 21)).astype(np.uint8)
            if bad.all():
                raise ValueError("The subject cannot be separated from the chroma background")
            _, owner = cv.distanceTransformWithLabels(
                bad, cv.DIST_L2, 5, labelType=cv.DIST_LABEL_PIXEL
            )
            rgb = rgb[bad == 0][owner - 1]
            if len(row) > 1:
                rgb = rgb[:, ::-1].copy()
                mask = mask[:, ::-1].copy()
            row.append(View(rgb, mask).crop())
        result.append(row)
    return result


def normalized(views, resolution):
    side = [views[0], views[2]]
    ends = [views[1], views[3]]
    widths = []
    for pair in [side, ends]:
        widths.append(
            round(resolution * np.mean([v.alpha.shape[1] / v.alpha.shape[0] for v in pair]))
        )
    if min(widths) < 8 or max(widths) > resolution * 4 or np.prod(widths) * resolution > 90_000_000:
        raise ValueError("Unsupported volume aspect ratio or memory requirement")
    return [
        View(
            cv.resize(v.rgb, (widths[i % 2], resolution), interpolation=cv.INTER_AREA),
            cv.resize(v.alpha, (widths[i % 2], resolution), interpolation=cv.INTER_AREA),
        )
        for i, v in enumerate(views)
    ]


def distance(mask):
    return cv.distanceTransform(np.ascontiguousarray(mask, dtype="uint8"), cv.DIST_L2, 5)


def inflate(mask):
    # Solve -Laplacian(phi) = 2 with zero boundary conditions over the
    # foreground. sqrt(phi) yields a rounded cross section even away from
    # distance ridges. Coarse-to-fine relaxation handles large components.
    if min(mask.shape) > 24:
        coarse = cv.resize(mask.astype("f"), None, fx=0.5, fy=0.5, interpolation=cv.INTER_AREA)
        phi = cv.resize(inflate(coarse > 0.45), mask.shape[::-1]) * 4
    else:
        phi = np.zeros_like(mask, "f")
    stencil = np.array([[0, 0.25, 0], [0.25, 0, 0.25], [0, 0.25, 0]], "f")
    for _ in range(34):
        phi = (cv.filter2D(phi, -1, stencil, borderType=cv.BORDER_CONSTANT) + 0.5) * mask
    return phi


def profile(v):
    mask = np.pad(v.alpha, 3)
    mask = cv.morphologyEx(
        (mask > 0.40).astype("uint8"),
        cv.MORPH_CLOSE,
        cv.getStructuringElement(cv.MORPH_ELLIPSE, (3, 3)),
    )
    d = distance(mask)
    phi = inflate(mask)
    return np.sqrt(np.maximum(0.05, phi)) * np.minimum(1, 0.6 + d * 0.16), mask.astype(bool)


def sections(views):
    r = len(views[0].alpha)

    def spans(view):
        m = np.pad(view.alpha, 3) > 0.5
        a = np.argmax(m, axis=1)
        b = m.shape[1] - np.argmax(m[:, ::-1], axis=1)
        width = np.where(m.any(axis=1), b - a, 0)
        return (a + b - m.shape[1]) / 2, width, m.sum(axis=1) / np.maximum(1, width)

    data = np.array([spans(v) for v in views])
    continuous = data[:, 2].mean(axis=0) > 0.91
    # A single broad continuous body still has a measured end-view width.
    # The local branch limiter only applies to articulated outlines.
    solid = continuous[3:-3].mean() > 0.91
    compact = continuous & (solid | (data[0, 1] < 0.245 * r))
    score = ndi.gaussian_filter1d(compact.astype("f"), 0.023 * r)
    s = np.clip((score - 0.10) / 0.82, 0, 1)

    def shape(pair):
        pos, width, _ = data[pair].mean(axis=0)
        valid = (width > 0).astype("f")
        center = ndi.gaussian_filter1d(pos * valid, 0.007 * r) / np.maximum(
            0.001, ndi.gaussian_filter1d(valid, 0.007 * r)
        )
        return center, ndi.gaussian_filter1d(width / 2, 0.007 * r)

    return s, *shape([0, 2]), *shape([1, 3])


def field(views, res):
    a, b, c, d = normalized(views, res)
    sy, sx = np.array(a.alpha.shape) + 6
    sz = b.alpha.shape[1] + 6
    z = np.arange(sz, dtype=np.float32) - (sz - 1) * 0.5
    output = np.full((sy, sx, sz), -3, np.float32)
    faces = np.pad(np.maximum(b.alpha, d.alpha), 3) > 0.36
    left, lmask = profile(a)
    right, rmask = profile(c)

    def blur(a, w):
        return cv.GaussianBlur(a.astype("f"), (0, 0), max(0.5, res * w))

    def mean(a, mask, w):
        return blur(mask * a, w) / np.maximum(0.002, blur(mask, w))

    def curve(a, w):
        return ndi.gaussian_filter1d(a.astype("f"), res * w)[:, None]

    # Confidence of disconnected side bands in an end-on silhouette.
    # Require lateral evidence separated from the mid-plane by a void.
    end_components = []
    for image in (b, d):
        alpha = np.pad(image.alpha, 3)
        closed = cv.morphologyEx(
            (alpha > 0.5).astype("uint8"), cv.MORPH_CLOSE, np.ones((3, 3), "uint8")
        )
        end_components.append(closed)
    gap = np.minimum(*end_components)
    # When a cleft in the end view separates the near and far branches,
    # estimate their centers from the paired transverse intervals.
    mid = abs(z) < 0.083 * res
    gap = 1 - curve(gap[:, mid].min(axis=1), 0.033)
    end_width = curve(np.max(faces * abs(z), axis=1), 0.012)
    end_area = curve(faces.sum(axis=1) / 2, 0.014)
    overlap = lmask & rmask
    common = np.sqrt(inflate(overlap))
    span = curve(common.max(axis=1), 0.014)
    scale = np.clip(end_area / np.maximum(1, span), 0.66, 0.92)
    center = curve(faces[:, abs(z) < 0.08 * res].mean(axis=1), 0.017)
    bilateral = np.clip((0.995 - center) * 6, 0, 1) * np.clip(
        (end_width / res - 0.062) / 0.036, 0, 1
    )
    # Choose the better supported of two cuts when fine contours differ.
    # Fit elliptical cross sections where all four projections agree on
    # a single compact support. Avoid duplicated relief on opposite sides.
    compact, xcenter, xrad, zcenter, zrad = sections([a, b, c, d])
    # Limit spurious lateral swelling where branches just merge with the
    # dominant component in one projection but remain distinct in another.
    continuous = compact[3:-3].mean() > 0.86
    if not continuous:
        zrad = np.minimum(zrad, 1.13 * xrad)
    x = np.arange(sx, dtype="f") - (sx - 1) / 2
    # Blend transverse extents rather than mixing clipped distance fields.
    ellipse = (
        np.sqrt(
            np.clip(1 - ((x[None, :] - xcenter[:, None]) / np.maximum(1, xrad[:, None])) ** 2, 0, 1)
        )
        * zrad[:, None]
    )
    if continuous:
        # Use the measured profile widths directly. The image fill fraction
        # sets the transition from rounded to near-rectangular sections.
        occupancy = np.mean([np.mean(v.alpha > 0.5) for v in (a, b, c, d)])
        power = np.clip(2 + (occupancy - np.pi / 4) * 28, 2, 8)
        ratio = np.abs(x[None, :] - xcenter[:, None]) / np.maximum(1, xrad[:, None])
        extent = (1 - np.minimum(ratio, 1) ** power) ** (1 / power) * zrad[:, None]
        for y in range(3, sy - 3):
            slab = extent[y, :, None] - np.abs(z[None, :] - zcenter[y])
            output[y] = np.where((extent[y] > 0)[:, None], slab, -2)
        return output
    for sign, phi, mask, other in [(1, left, lmask, right), (-1, right, rmask, left)]:
        radius = mean(phi, mask, 0.015)
        # Large compact volumes tend to be centered in the opposing views.
        # Branches that extend to the outer support have a smaller radius.
        # Infer a shared core for thin features from opposing silhouettes.
        # Prevent nearly planar features rippling across the transverse axis.
        kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, (int(0.04 * res) * 2 + 1,) * 2)
        limb = cv.dilate((phi > 0.040 * res).astype("uint8"), kernel)
        thick = mean(limb, mask, 0.013)
        thin = np.clip((radius / res - 0.010) / 0.015, 0, 1) * thick
        small = np.clip((0.090 - radius / res) / 0.039, 0, 1)
        spread = np.clip((end_width / res - 0.091) / 0.044, 0, 1)
        differs = mean(np.clip((phi - other) / (0.041 * res), 0, 1), mask, 0.016)
        branch = np.maximum.reduce(
            [spread * small, np.broadcast_to(bilateral, mask.shape), differs * small]
        )
        branch = np.maximum(
            branch,
            np.clip((gap - 0.065) * 2.1, 0, 1) * np.clip((end_width / res - 0.065) / 0.024, 0, 1),
        )
        branch *= thin
        branch = mean(branch, mask, 0.012)
        # Prefer observed peripheral widths when supported on this side.
        rim = curve(np.max(faces * np.maximum(z * sign, 0), axis=1), 0.011)
        offset = mean(branch * np.clip(rim - radius * 1.12, 0, res * 0.16), mask, 0.014)
        offset *= np.clip((radius / res - 0.012) / 0.017, 0, 1)
        support = ndi.gaussian_filter1d((rim[:, 0]), res * 0.02)[:, None]
        offset = np.maximum(offset, np.maximum(0, support * 0.66) * branch)
        # Keep narrow, low-clearance contact structures around their
        # shared axis. Neighborhood diffusion propagates the branch offset.
        medial = np.minimum(mean(phi, mask, 0.008), radius)
        offset *= np.clip((medial / res - 0.013) / 0.021, 0, 1)
        offset = mean(offset, mask, 0.018)
        offset = mean(offset, mask, 0.012)
        width = phi * scale * (1 - 0.28 * branch)
        width = np.minimum(width, np.maximum(1, 0.049 * res + (1 - branch) * 0.11 * res))
        width = np.minimum(width, np.maximum(1, rim * 1.04 - offset))
        if sign == -1:
            # At the smallest scales keep one faithful profile rather than
            # duplicating unsupported filaments from inconsistent projections.
            mask = mask & (thick > 0.45) & (radius > res * 0.026)
        weight = compact[:, None]
        width = width * (1 - weight) + ellipse * weight
        center = sign * offset * (1 - weight) + zcenter[:, None] * weight
        mask = np.where(weight > 0.5, ellipse > 0.1, mask)
        for y in range(sy):
            contour = width[y, :, None] - np.abs(z[None, :] - center[y, :, None])
            contour = np.where(mask[y, :, None], contour, -1.2)
            np.maximum(output[y], contour, out=output[y])
    # A modest smoothing along the vertical axis reduces inconsistent
    # inter-row correspondences on large forms, preserving thin structures.
    hm = ndi.gaussian_filter(cv.resize((common), (sx, sy)), res * 0.022)
    weight = np.clip((hm / res - 0.024) / 0.04, 0, 1)
    original = np.clip(output, -4, 4)
    blurred = ndi.gaussian_filter1d(original, res * 0.018, axis=0)
    return original + (blurred - original) * weight[:, :, None] * 0.85


def reconnect(volume, labels, sizes, resolution):
    # Connect near misses from cross-view misregistration. For each shell,
    # find its closest pair of supported voxels with the main surface. Limit
    # repairs to small gaps, never bridge separate distant detections.
    from scipy.spatial import cKDTree

    main = int(np.argmax(sizes))
    boxes = ndi.find_objects(labels)
    for k in np.argsort(-sizes)[1:]:
        if sizes[k] < max(12, sizes[main] * 0.0015):
            break
        box = tuple(
            slice(max(0, b.start - int(0.09 * resolution)), b.stop + int(0.09 * resolution))
            for b in boxes[k - 1]
        )
        chunk = labels[box]
        a = np.argwhere(chunk == main)
        b = np.argwhere(chunk == k)
        if not len(a) or not len(b):
            continue
        dist, where = cKDTree(a).query(b)
        near = np.argmin(dist)
        if dist[near] > 0.084 * resolution:
            continue
        p = a[where[near]] + np.array([s.start for s in box])
        q = b[near] + np.array([s.start for s in box])
        r = max(1.7, 0.006 * resolution)
        for t in np.linspace(p, q, int(dist[near] * 2) + 2):
            lo = np.maximum(0, (t - r - 2).astype(int))
            hi = np.minimum(volume.shape, (t + r + 3).astype(int))
            patch = volume[tuple(map(slice, lo, hi))]
            delta = np.indices(patch.shape).transpose(1, 2, 3, 0) + lo - t
            np.maximum(patch, r - np.linalg.norm(delta, axis=3), out=patch)


def surface(volume, resolution):
    # Small subpixel closing avoids pinholes where thin silhouettes meet.
    volume = ndi.gaussian_filter(volume, 0.66, mode="nearest", truncate=2.5)
    mask = volume > -0.18
    labels, n = ndi.label(mask)
    sizes = np.bincount(labels.ravel())
    sizes[0] = 0
    if n == 0:
        raise ValueError("The predicted views have no common support")
    keep = sizes > max(12, sizes.max() * 0.0015)
    volume[~keep[labels] & mask] = -1.0
    reconnect(volume, labels, sizes, resolution)
    volume[[0, -1], :, :] = -3
    volume[:, [0, -1], :] = -3
    volume[:, :, [0, -1]] = -3
    # The Lewiner algorithm resolves ambiguous cells. Padding keeps the
    # isosurface entirely inside the sampled domain.
    xyz, faces, _, _ = marching_cubes(volume, -0.18, allow_degenerate=False, method="lewiner")
    y, x, z = xyz.T
    points = (
        np.column_stack(
            (x - (volume.shape[1] - 1) / 2, resolution + 2.5 - y, z - (volume.shape[2] - 1) / 2)
        )
        / resolution
    )
    mesh = trimesh.Trimesh(points, faces, process=False)
    if mesh.volume < 0:
        mesh.invert()
    # Smooth the tessellation without collapsing the narrow pieces.
    trimesh.smoothing.filter_taubin(mesh, lamb=0.56, nu=0.51, iterations=6)
    return mesh
