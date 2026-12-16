"""Reproject a generated panorama, blend in observations and build a walkable shell.

Units are metres, camera looks toward -Z. Only the original frustum carries
measured normals. Beyond it the radial depth is an explicit assumption.
"""

import cv2 as cv
import numpy as np
import trimesh
from PIL import Image


def _mesh(points, faces, uv, image):
    visual = trimesh.visual.texture.TextureVisuals(
        uv=np.reshape(uv, (-1, 2)), image=Image.fromarray(np.ascontiguousarray(image))
    )
    return trimesh.Trimesh(np.reshape(points, (-1, 3)), faces, visual=visual, process=False)


def _grid(rows, cols):
    j = np.arange(rows * cols, dtype=np.int32).reshape(rows, cols)[:-1, :-1].ravel()
    return np.vstack(
        (np.stack((j, j + cols, j + 1), 1), np.stack((j + 1, j + cols, j + cols + 1), 1))
    )


def _registration(photo, pano):
    """Reject spurious matches and homographies extrapolating through a pole."""
    h, w = photo.shape[:2]
    ph, pw = pano.shape[:2]
    sift = cv.SIFT_create(nfeatures=7500)
    k, a = sift.detectAndCompute(cv.cvtColor(photo, cv.COLOR_RGB2GRAY), None)
    l, b = sift.detectAndCompute(cv.cvtColor(pano, cv.COLOR_RGB2GRAY), None)
    if a is None or b is None or len(b) < 2:
        return None
    pairs = [p for p, q in cv.BFMatcher().knnMatch(a, b, k=2) if p.distance < 0.82 * q.distance]
    if len(pairs) < 12:
        return None
    src = np.array([k[p.queryIdx].pt for p in pairs])
    dst = np.array([l[p.trainIdx].pt for p in pairs])
    mat, valid = cv.findHomography(src, dst, cv.RANSAC, 0.0098 * ph)
    if mat is None or valid.sum() < 12:
        return None
    span = np.ptp(src[valid.ravel() > 0], axis=0)
    if min(span / [w, h]) < 0.16:
        return None
    check = np.array([[0, 0, 1], [w, 0, 1], [0, h, 1], [w, h, 1]], float) @ mat.T
    if np.min(check[:, 2]) < 0.28:
        return None
    u, v = (check[:, :2] / check[:, 2:]).T
    if (
        u.min() < 0.08 * pw
        or u.max() > 0.92 * pw
        or min(u[1::2] - u[::2]) < 0.04 * pw
        or min(v[2:] - v[:2]) < 0.1 * ph
        or v.min() < 0
        or v.max() > 1.18 * ph
    ):
        return None
    return mat


def _blend(a, b, weight):
    return cv.blendLinear(b, a, weight.astype("f"), (1 - weight).astype("f"))


def _texture_warp(mat, shape, pano, f, horizon):
    """Match the two lenses in the source region, without extrapolating
    the planar homography through the rest of the panorama sphere."""
    _, w = shape
    ph, pw = pano.shape[:2]
    base = 0.5
    scale = 1.0
    v0 = 0.5
    if mat is not None:
        p = np.array([[0, horizon, 1], [w, horizon, 1], [w / 2, horizon, 1]]) @ mat.T
        p = p[:, :2] / p[:, 2:]
        base = np.clip(p[:2, 0].mean() / pw, 0.39, 0.61)
        scale = np.clip(np.pi * (p[1, 0] - p[0, 0]) / (pw * np.arctan(0.5 * w / f)), 0.85, 2.4)
        v0 = np.clip(p[2, 1] / ph, 0.47, 0.54)

    def warp(az, el):
        # A broad shoulder to the yaw mapping avoids stretching verticals
        # along both sides of the measured field.
        a = np.abs(az) / np.pi
        k = 0.196
        s = 1 - (scale - 1) * k / (1 - k)
        q = s * a + (1 - s) * np.tanh(a / k) / np.tanh(1 / k)
        u = 0.5 + (base - 0.5) * (1 - q) + np.sign(az) * 0.5 * q
        zoom = 1 + 0.68 * (scale - 1) * np.exp(-((az / 0.66) ** 2))
        v = 0.5 - np.arctan2(np.sin(el) * zoom, np.cos(el)) / np.pi
        v += (v0 - 0.5) * np.exp(-((az / 0.5) ** 2)) * np.cos(el)
        # Preserve the last strip of pavement at the horizon line, even
        # if the generated panorama is centered slightly above the horizon.
        below = np.maximum(0.0, -el)
        v += 0.066 * (1 - np.exp(-below / 0.085)) * np.cos(el) * (1 - np.exp(-((az / 0.62) ** 2)))
        return u * pw, v * ph

    return warp


def _panorama(pano, warp, distance, eye):
    # The ring at street level is shared between floor and environment.
    # A finite radius allows translation without projecting pavement skyward.
    h, w = pano.shape[:2]
    n = 720
    angle = np.linspace(-np.pi, np.pi, n + 1)
    low = -np.arctan(eye / distance)
    high = np.arccos(distance / max(4 * distance, 120))
    az, el = np.meshgrid(angle, np.linspace(high, low, 112))
    points = np.stack(
        (distance * np.sin(az), eye + distance * np.tan(el), -distance * np.cos(az)), axis=-1
    )
    # Close the visible zenith.
    points[0, :, 0] = 0
    points[0, :, 2] = 0
    el[0] = np.pi / 2
    u, v = warp(az, el)
    uv = np.stack((u / w, 1 - v / h), axis=-1)
    # The collapsed pole needs only the second triangle from each quad.
    faces = _grid(*az.shape)[n:]
    return _mesh(points, faces, uv, pano)


def _ground(photo, visible, pano, warp, f, horizon, eye, distance):
    """Polar sampling concentrates ground texture resolution near the photo."""
    h, w = photo.shape[:2]
    n = int(np.clip(4 * w, 3072, 6144))
    m = int(np.clip(0.62 * h, 768, 1536))

    def polar(s, t):
        yaw = s * np.pi
        beta = (np.pi / 2 - np.arctan2(eye, distance)) * t
        radius = eye * np.tan(beta)
        return yaw, radius

    texture = np.empty((m, n, 3), np.uint8)
    # Conservative erosion around segmentation fringes.
    ok = cv.distanceTransform(visible.astype(np.uint8), cv.DIST_L2, 3)
    ok = np.clip((ok - 0.008 * h) / max(14, h * 0.015), 0, 1)
    for start in range(0, m, 128):
        part = texture[start : start + 128]
        az, r = polar(
            *np.meshgrid(
                np.linspace(-1, 1, n, dtype="f"),
                1 - np.arange(start, start + len(part), dtype="f") / (m - 1),
            )
        )
        # The outer panorama has a wider lens than the photograph. Reduce
        # its horizontal magnification under foreground foot contacts while
        # retaining the original seam at the perimeter and behind the eye.
        k = np.exp(-((az / 0.62) ** 2)) * np.clip((distance - r) / (0.5 * distance), 0, 1)
        u, v = warp(az * (1 - 0.54 * k), -np.arctan2(eye, r))
        bg = cv.remap(
            pano, u.astype("f"), v.astype("f"), cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE
        )
        x = (w / 2 + f * np.tan(az)).astype("f")
        y = (horizon + eye * f / np.maximum(0.01, r * np.cos(az))).astype("f")
        mask = cv.remap(ok, x, y, cv.INTER_LINEAR)
        mask *= np.clip(np.minimum(np.minimum(x, w - x), h - y) / (0.10 * h), 0, 1)
        part[:] = _blend(bg, cv.remap(photo, x, y, cv.INTER_LINEAR), mask)
    s, t = np.meshgrid(np.linspace(-1, 1, 721), np.linspace(1, 0, 97))
    az, r = polar(s, t)
    xyz = np.stack((r * np.sin(az), r * 0, -r * np.cos(az)), -1)
    # The innermost ring collapses to a point, so omit zero-area faces.
    faces = _grid(*s.shape)[: -(s.shape[1] - 1)]
    return _mesh(xyz, faces, np.stack((0.5 + 0.5 * s, t), -1), texture)


def _grounding(mask, horizon, f, eye):
    """Estimate the distant wall foot from high-confidence floor pixels."""
    h, w = mask.shape
    support = cv.erode(mask.astype(np.uint8), np.ones((5, 5), np.uint8))
    support[: int(horizon + 0.035 * h)] = 0
    contacts = np.argmax(support, axis=0)
    if np.count_nonzero(contacts) < 0.02 * w:
        return eye * 14
    foot = np.percentile(contacts[contacts > 0], 4)
    return np.clip(f * eye / (foot - horizon), eye * 4, eye * 25)


def _parts(labels, normals, foreground, floor):
    # Split off narrow standing and branching components that cross most
    # of the measured wall. Retain broad label regions as background planes.
    _h, w = labels.shape
    seed = np.zeros_like(labels, dtype="uint8")
    attachments = np.zeros_like(seed)
    hist = np.bincount(labels.ravel())
    for i in np.flatnonzero(hist > labels.size * 0.001):
        if not i or hist[i] > labels.size * 0.13:
            continue
        masks = ((labels == i) & ~foreground).astype(np.uint8)
        _, ids, stats, _ = cv.connectedComponentsWithStats(masks)
        for k, (x, y, b, d, area) in enumerate(stats[1:], 1):
            if area < labels.size * 0.0008 or y > floor * 0.8:
                continue
            reg = np.s_[y : y + d, x : x + b]
            blob = ids[reg] == k
            normal = normals[reg][blob].astype("f")
            variation = np.mean(np.abs(normal - np.median(normal, 0)) > 25)
            vertical = d > 4 * b and b < 0.095 * w and d > 0.24 * floor
            branching = area < 0.33 * b * d and d > 0.25 * floor and b < 0.38 * w
            if (vertical or branching) and variation > 0.30:
                seed[reg][blob] = 1
            elif (variation > 0.31 or (b > d * 1.45 and area > 0.5 * d * b)) and b < 0.28 * w:
                attachments[reg][blob] = 1
    grow = max(5, int(0.018 * w))
    for _ in range(2):
        near = cv.dilate(seed, np.ones((grow, grow), np.uint8))
        _, ids = cv.connectedComponents(attachments)
        valid = np.unique(ids[near != 0])
        seed[np.isin(ids, valid[valid > 0])] = 1
    return cv.morphologyEx(seed, cv.MORPH_CLOSE, np.ones((5, 5), np.uint8))


def _stitch(pano):
    """Stitch an inconsistent equirectangular image across its rear meridian."""
    h, w = pano.shape[:2]
    band = max(6, int(w * 0.055))
    if np.mean(cv.absdiff(pano[:, :1], pano[:, -1:])) < 16:
        return pano
    # Match the low-frequency brightness across the overlap. Keep the
    # contrast of individual pixels and find a low-error cut for details.
    end, start = pano[:, -band:], pano[:, :band]
    cost = cv.blur(cv.absdiff(end, start).astype("f").mean(2), (5, 5))
    cost[:, :3] += 500
    cost[:, -3:] += 500
    offsets = np.zeros_like(cost, dtype=np.int8)
    for i in range(1, h):
        above = np.pad(cost[i - 1], 1, constant_values=np.inf)
        options = np.stack((above[:-2] + 2, above[1:-1], above[2:] + 2))
        cost[i] += np.min(options, 0)
        offsets[i] = np.argmin(options, 0) - 1
    cut = np.empty(h, dtype=int)
    cut[-1] = cost[-1].argmin()
    for i in range(h - 1, 0, -1):
        cut[i - 1] = cut[i] + offsets[i, cut[i]]
    blend = (np.arange(band)[None] >= cut[:, None]).astype("f")
    soft = cv.blur(blend, (band // 3 + 1, band // 3 + 1))
    fade = cv.GaussianBlur(blend, (0, 0), 2)
    a = _blend(end, start, fade)
    low = cv.blur(start.astype("f") - end, (band // 4, band // 4))
    adjusted = np.clip(a + (soft - fade)[..., None] * low, 0, 255).astype("uint8")
    mid = band // 2
    wrap = np.concatenate((adjusted[:, mid:], pano[:, band:-band], adjusted[:, :mid]), axis=1)
    # Retain exact center-pixel coordinates used for registration.
    dst = pano.copy()
    k = max(band, w // 4)
    dst[:, :k] = cv.resize(wrap[:, : k - mid], (k, h))
    dst[:, -k:] = cv.resize(wrap[:, -(k - band + mid) :], (k, h))
    return dst


def _heal(image, holes):
    h, w = image.shape[:2]
    small = cv.resize(image, (max(8, w // 3), max(8, h // 3)), interpolation=cv.INTER_AREA)
    erase = cv.dilate(holes.astype(np.uint8), np.ones((11, 11), np.uint8))
    flat = cv.inpaint(small, cv.resize(erase, small.shape[1::-1]), 3, cv.INPAINT_NS)
    # Search horizontally for a texture donor following the local scanline.
    # This preserves perspective and hard horizontal detail in the gaps.
    known = cv.resize(erase, small.shape[1::-1]) == 0
    y, x = np.where(~known)
    if not len(y) or not np.any(known):
        return image
    sw = small.shape[1]
    ref = cv.blur(flat, (5, 5)).astype("f")
    source = cv.blur(small, (5, 5)).astype("f")
    best = np.full(y.shape, 1.0e6)
    delta = np.zeros_like(y)
    sample = ref[y, x]
    valid = cv.erode(known.astype("uint8"), np.ones((7, 7), np.uint8)) > 0
    steps = np.unique(np.geomspace(3, max(4, sw // 4), 17).astype(int))
    for sign in (-1, 1):
        for step in steps:
            u = np.clip(x + sign * step, 0, sw - 1)
            err = np.abs(source[y, u] - sample).mean(1) + 4 * step / sw
            use = valid[y, u] & (err < best)
            best[use] = err[use]
            delta[use] = u[use] - x[use]
    offset = np.zeros_like(small[:, :, 0], np.float32)
    offset[y, x] = delta
    yy, xx = np.where(erase)
    u = np.clip(xx + offset[(yy * offset.shape[0]) // h, (xx * sw) // w].astype(int) * 3, 0, w - 1)
    fill = cv.resize(flat, (w, h))
    weight = (0.85 * (erase[yy, u] == 0))[:, None]
    fill[yy, xx] = np.clip(fill[yy, xx] * (1 - weight) + image[yy, u] * weight, 0, 255)
    return _blend(image, fill, cv.blur(erase.astype("f"), (5, 5)))


def _clear_projections(pano, parts, mat, horizon):
    if mat is None or not np.any(parts):
        return pano
    h = parts.shape[0]
    # The generated view may continue a vertical support well beyond a
    # foreground occlusion. Extrapolate only columns crossing the horizon.
    projected = parts.copy()
    base = int(horizon * 0.92)
    cols = projected[int(base * 0.18) : base].mean(axis=0) > 0.73
    projected[base : int(base + 0.188 * h), cols] = 1
    mask = cv.warpPerspective(projected, mat, pano.shape[1::-1])
    ph = pano.shape[0]
    band = int(0.545 * ph)
    cols = np.flatnonzero(mask[int(0.30 * ph) : band].mean(0) > 0.51)
    mask[band : int(0.624 * ph), cols] = 1
    projected = cv.dilate(mask, np.ones((13, 13), np.uint8))
    # Continue road detail to avoid projecting the feet of standing
    # objects onto the new ground plane. Texture comes from nearby ground.
    return _heal(pano, projected)


def _plate(photo, foreground, pano, mat, parts):
    h, w = foreground.shape
    if mat is not None:
        generated = cv.warpPerspective(
            pano, np.linalg.inv(mat), (w, h), borderMode=cv.BORDER_REFLECT
        )
        weight = cv.distanceTransform((~foreground).astype(np.uint8), cv.DIST_L2, 3)
        plate = _blend(generated, photo, np.clip((weight - h * 0.008) / (0.015 * h), 0, 1))
    else:
        parts = np.maximum(parts, foreground.astype(np.uint8))
        plate = photo
    # The generated plate still contains standing components. Hide their
    # projections on the facade to keep translational parallax consistent.
    return _heal(plate, parts)


def _wall(photo, normals, omitted, f, horizon, eye, distance, pano, warp, far):
    h, w = photo.shape[:2]
    # Integrate robust horizontal surface orientations along the wall foot.
    tilt = (127.5 - normals[:, :, 0]) / np.maximum(50, normals[:, :, 2].astype("f") - 127.5)
    valid = ~omitted & (normals[:, :, 1] > 99) & (normals[:, :, 1] < 155) & (normals[:, :, 2] > 185)
    if valid.sum() < 0.08 * h * w:
        return None
    nx, ny = min(448, w), min(340, h)
    span = 1.9
    xs = np.linspace((1 - span) * w / 2, (1 + span) * w / 2, nx)
    top = -0.32 * h
    profile = cv.blur(np.where(valid, tilt, 0).astype("f"), (int(0.1 * w) + 1, h))
    cnt = cv.blur(valid.astype("f"), (int(0.1 * w) + 1, h))
    row = int(0.36 * h)
    slope = (profile[row] / np.maximum(0.1, cnt[row]))[xs.astype(int).clip(0, w - 1)]
    depth = np.exp(np.cumsum(np.clip(slope, -0.95, 0.95)) * w * span / nx / f)
    depth *= distance / np.median(depth)
    edge = np.clip((np.abs(xs / w - 0.5) - 0.5) / ((span - 1) / 2), 0, 1)
    ramp = edge * edge * (3 - 2 * edge)
    # Merge unseen wings into the generated shell at their outer edges.
    ceiling = far / np.hypot((xs - w / 2) / f, 1)
    depth = np.minimum(depth, ceiling * 0.97) * (1 - ramp) + ceiling * 1.002 * ramp
    u, v = np.meshgrid(xs, np.linspace(0, 1, ny))
    y = top + (horizon + eye * f / depth - top) * v
    relief = np.zeros_like(y)
    # Screened normal integration gives fine physical relief over the
    # larger plane. Compute only on well-observed surfaces.
    sx = (u[:, 1] - u[:, 0])[:, None]
    sy = y[1] - y[0]
    ax = ((u - w / 2) / f).astype("f")
    ay = ((horizon - y) / f).astype("f")

    def at(a):
        return cv.remap(a, u.astype("f"), y.astype("f"), cv.INTER_LINEAR)

    n = at(normals).astype("f") - 127.5
    n[:, :, 0] *= -1
    div = np.maximum(40, n[:, :, 2] - ax * n[:, :, 0] - ay * n[:, :, 1])
    ok = at((~omitted).astype("f")) > 0.9
    px = cv.blur(np.where(ok, n[:, :, 0] / div, 0), (3, 3))
    py = cv.blur(np.where(ok, -n[:, :, 1] / div, 0), (3, 3))
    dx = np.clip(px - cv.blur(px, (25, 25)), -1, 1) * sx / f
    dy = np.clip(py - cv.blur(py, (25, 25)), -1, 1) * sy / f
    rhs = -(np.gradient(dx, axis=1) + np.gradient(dy, axis=0)) * ok
    for _ in range(40):
        relief[1:-1, 1:-1] = (
            relief[:-2, 1:-1]
            + relief[2:, 1:-1]
            + relief[1:-1, :-2]
            + relief[1:-1, 2:]
            + rhs[1:-1, 1:-1]
        ) / 4.025
    d = depth[None, :] * (1 + np.clip(relief, -0.012, 0.012) * np.clip((1 - v) * 15, 0, 1))
    xyz = np.stack((ax * d, eye + ay * d, -d), -1).reshape(-1, 3)

    # Reproject the missing border into the same rays as the sky. This
    # prevents the original photo's rectangular edge becoming a silhouette.
    bottom = max(y[-1]) + 3
    uv = np.stack(((u - xs[0]) / (xs[-1] - xs[0]), (bottom - y) / (bottom - top)), -1).reshape(
        -1, 2
    )
    tw = min(2560, int(span * w))
    th = min(3072, max(2, int((bottom - top) * tw / (span * w))))
    tex = np.empty((th, tw, 3), np.uint8)
    for j in range(0, th, 128):
        part = tex[j : j + 128]
        a, b = np.meshgrid(
            np.linspace(xs[0], xs[-1], tw, dtype="f"),
            top + (bottom - top) * np.arange(j, j + len(part), dtype="f") / (th - 1),
        )
        a, b = a.astype("f"), b.astype("f")
        az = np.arctan((a - w / 2) / f)
        uu, vv = warp(az, np.arctan((horizon - b) * np.cos(az) / f))
        generated = cv.remap(pano, uu.astype("f"), vv.astype("f"), cv.INTER_LINEAR)
        original = cv.remap(photo, a, b, cv.INTER_LINEAR)
        blend = np.clip(np.minimum(np.minimum(a, w - a), np.minimum(b, h - b)) / (0.065 * w), 0, 1)
        part[:] = _blend(generated, original, blend)
    return _solid(xyz, xyz - [0, 0, distance * 0.18], _grid(ny, nx), uv, tex)


def _solid(front, back, faces, uv, tex):
    n = len(front)
    # Opposite winding at rear. Join every open loop, including holes.
    e = np.concatenate((faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]))
    _, pos, cnt = np.unique(
        np.min(e, 1).astype("int64") * n + np.max(e, 1), return_index=True, return_counts=True
    )
    a, b = e[pos[cnt == 1]].T
    sides = np.vstack((np.stack((b, a, a + n), 1), np.stack((b, a + n, b + n), 1)))
    return _mesh(
        np.vstack((front, back)),
        np.vstack((faces, n + faces[:, ::-1], sides)),
        np.vstack((uv, uv)),
        tex,
    )


def _uprights(photo, parts, d, f, hz, eye):
    # A sampled sheet is thickened in both directions. Its cross-sections
    # use a local medial radius, so thin branches taper independently.
    h, w = parts.shape
    support = d * 0.81
    foot = min(int(hz + eye * f / support), h - 2)
    if foot < 12 or foot <= hz + 1 or hz < 16:
        return None
    mask = parts[: foot + 1].copy()
    tex = photo[: foot + 1].copy()
    # Extend only long, nearly continuous columns where foreground
    # occlusion interrupts support. Preserve gaps between attachments.
    groups, comp, bounds, _ = cv.connectedComponentsWithStats(mask)
    for k in range(1, groups):
        x, y, _b, l, area = bounds[k]
        if y + l < 0.66 * foot or area < h * w * 0.003:
            mask[comp == k] = 0

    # Regions clipped at the upper frame edge may extend above the photo.
    extra = int(0.14 * h)
    top = mask[: int(0.23 * h)].mean(0) > 0.84
    # Keep a generous band for bending components that reach the base.
    root = mask[int(hz * 0.94) : int(hz * 1.055)].mean(0) > 0.66
    base = mask[int(hz * 0.12) : int(hz * 0.94)].mean(0) > 0.71
    low = mask[int(hz * 0.8) : int(hz * 0.92)].mean(0) > 0.82
    bottom = root | (base & low)
    for a in np.flatnonzero(bottom):
        ids = np.flatnonzero(mask[:, a])
        if not len(ids):
            continue
        j = ids[-1]
        rows = np.arange(j + 1, foot + 1)
        donor = ids[(ids > j - 0.085 * h) & (ids <= j - 0.014 * h)]
        if len(donor) < 3:
            donor = ids[-max(1, int(0.04 * h)) :]
        # Reflect the available texture at the missing joint and
        # attenuate the contrast of details that would visibly repeat.
        cycles = np.arange(len(rows)) % (len(donor) * 2)
        samples = donor[np.abs(cycles - len(donor)).clip(max=len(donor) - 1)]
        original = tex[samples, a]
        average = np.median(tex[donor, a], axis=0)
        tex[rows, a] = original * 0.48 + average * 0.52
        mask[rows, a] = 1

    tall = np.zeros((extra, w), np.uint8)
    tall[:, top] = 1
    mask = np.vstack((tall, mask))
    src = tex[: min(extra, int(h * 0.13))]
    indices = np.linspace(len(src) - 1, 0, extra).astype(int)
    tex = np.vstack((src[indices], tex))
    foot += extra
    hz += extra

    # Sample valid cells and suppress isolated diagonal connections.
    step = min(w, foot, max(2, round(max(w, h) / 850)))
    cut = cv.resize(mask.astype("f"), (w // step, foot // step), interpolation=cv.INTER_AREA) > 0.42
    if not cut.any():
        return None
    tl, tr = cut[:-1, :-1], cut[:-1, 1:]
    bl, br = cut[1:, :-1], cut[1:, 1:]
    for _ in range(3):
        tl[(tr & bl) & ~(tl | br)] = True
        tr[(tl & br) & ~(tr | bl)] = True
    # Discard fragments detached by resampling, such as a stray branch
    # tip or a freestanding highlight. The retained solids all meet ground.
    _, ids = cv.connectedComponents(cut.astype(np.uint8), connectivity=4)
    roots = np.unique(ids[-1])
    roots = roots[roots > 0]
    if not len(roots):
        return None
    cut = np.isin(ids, roots)
    ny, nx = cut.shape
    all_faces = _grid(ny + 1, nx + 1)[np.tile(cut.ravel(), 2)]
    index, faces = np.unique(all_faces, return_inverse=True)
    faces = faces.reshape(-1, 3)
    y, x = np.unravel_index(index, (ny + 1, nx + 1))
    u, v = x * (w - 1) / nx, y * foot / ny
    edt = cv.distanceTransform(mask, cv.DIST_L2, 5)
    radius = cv.dilate(edt, np.ones((int(0.055 * w) + 1,) * 2, np.uint8))
    radius = np.minimum(radius, 0.04 * w)
    span = np.sqrt(np.maximum(0, edt * (2 * radius - edt)))
    span = cv.GaussianBlur(span, (0, 0), step * 0.8)
    half = np.maximum(1, span[v.astype(int), u.astype(int)]) * support / f
    middle = np.stack(
        ((u - w / 2) * support / f, eye * (foot - v) / (foot - hz), np.full_like(u, -support)), -1
    )
    delta = np.stack((half * 0, half * 0, half), -1)
    # Pad the texture to keep edges from sampling unrelated background.
    interior = cv.erode(mask, np.ones((5, 5), np.uint8))
    if not interior.any():
        return None
    _, owners = cv.distanceTransformWithLabels(
        1 - interior, cv.DIST_L2, 5, labelType=cv.DIST_LABEL_PIXEL
    )
    tex = tex[interior > 0][owners - 1]
    uv = np.stack((u / w, 1 - v / (foot + 1)), -1)
    return _solid(middle + delta, middle - delta, faces, uv, tex)


def environment(photo, normals, labels, foreground, panorama, focal, horizon, eye_y):
    """Build textured world-space meshes from one calibrated image and its predictions."""
    h, w = labels.shape
    if (
        photo.shape != (h, w, 3)
        or normals.shape != photo.shape
        or foreground.shape != (h, w)
        or panorama.ndim != 3
        or panorama.shape[2] != 3
        or min(h, w, *panorama.shape[:2]) < 32
    ):
        raise ValueError("Expected aligned RGB photo, normals and masks, plus RGB panorama")
    if not (0 < horizon < h - 3 and focal > 0 and eye_y > 0 and np.isfinite(focal + eye_y)):
        raise ValueError("Invalid photo calibration")
    foreground = np.asarray(foreground, dtype=bool)
    mat = _registration(photo, panorama)
    warp = _texture_warp(mat, (h, w), panorama, focal, horizon)
    floor = ((labels == 0) | (normals[:, :, 1] > 225)) & ~foreground
    floor[: int(horizon)] = False
    floor &= normals[:, :, 1] > 190
    d = _grounding(floor, horizon, focal, eye_y)
    far = d * 1.24
    parts = _parts(labels, normals, foreground, horizon + eye_y * focal / d)
    panorama = _clear_projections(_stitch(panorama), parts, mat, horizon)
    out = {
        "sky": _panorama(panorama, warp, far, eye_y),
        "ground": _ground(photo, floor, panorama, warp, focal, horizon, eye_y, far),
    }
    plate = _plate(photo, foreground, panorama, mat, parts)
    wall = _wall(
        plate,
        normals,
        foreground | floor | (parts > 0),
        focal,
        horizon,
        eye_y,
        d,
        panorama,
        warp,
        far,
    )
    if wall is not None:
        out["wall_0"] = wall
        structures = _uprights(photo, parts, d, focal, horizon, eye_y)
        if structures is not None:
            out["uprights"] = structures
    return out
