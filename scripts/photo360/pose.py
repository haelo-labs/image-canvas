"""Fit grounded, uncalibrated solids to source-view masks."""

import cv2 as cv
import numpy as np
from scipy.optimize import minimize


def rotation(yaw):
    c, s = np.cos(np.deg2rad(yaw)), np.sin(np.deg2rad(yaw))
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def place(mesh, mask, foreground, photo, focal, horizon, eye, colors, prior=None, seed=1):
    h, w = mask.shape
    scale = 384 / max(h, w)
    height = round(h * scale)
    width = round(w * scale)
    f = focal * scale
    hz = horizon * scale
    target = cv.resize(mask.astype("f"), (width, height), interpolation=cv.INTER_AREA)
    occluder = cv.resize(
        (foreground & ~mask).astype("f"), (width, height), interpolation=cv.INTER_AREA
    )
    rgb = cv.resize(photo, (width, height), interpolation=cv.INTER_AREA)
    ys, xs = np.where(target > 0.32)
    if not len(ys):
        raise ValueError("Insufficient mask support")
    ymin, ymax = np.quantile(ys, [0.002, 0.998])
    visible_height = max(1.0, ymax - ymin)
    # A true contact point is rarely visible on a partially occluded object.
    # Penalize outside-mask projections less if another object covers them.
    bs = eye * f / max(height * 0.045, ymax - hz)
    size = eye * (ymax - ymin) / max(height * 0.045, ymax - hz)
    center = xs.mean()
    rng = np.random.default_rng(seed)
    ids = rng.choice(len(mesh.vertices), min(len(mesh.vertices), 15000), replace=False)
    points = mesh.vertices[ids].astype("f")
    sample = colors[ids].astype("f")

    truth = np.sum(target)

    def score(params):
        x, yaw, z, k = params
        if (
            z < 0.95
            or z > bs * 1.7
            or z < bs * 0.66
            or k < size * 0.74
            or k > size * 1.32
            or k > z * 1.35
        ):
            return 2.0
        a, b, c = (points @ (rotation(yaw) * k).T.astype("f")).T
        iz = f / (z - c)
        u = ((a + (x - width * 0.5) * z / f) * iz + width * 0.5).astype(np.int32)
        v = ((eye - b) * iz + hz).astype(np.int32)
        valid = (u >= 0) & (u < width) & (v >= 0) & (v < height)
        u, v = u[valid], v[valid]
        cover = np.zeros((height, width), np.uint8)
        cover[v, u] = 1
        cover = cv.morphologyEx(cover, cv.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        hit = np.sum(cover * target)
        spill = np.sum(cover * (1 - target) * (1 - 0.81 * occluder))
        iou = hit / max(1, truth + spill)
        if not len(u):
            return 2.0
        # Compare only the nearest sampled surface against visible pixels.
        depth = np.full((height, width), -np.inf, "f")
        np.maximum.at(depth, (v, u), c[valid])
        ok = (target[v, u] > 0.55) & (c[valid] + k * 0.015 > depth[v, u])
        err = 0.6 if ok.sum() < 40 else np.abs(sample[valid][ok] - rgb[v[ok], u[ok]]).mean() / 180
        # Only regularize ambiguous, incomplete observations if other
        # subjects with the same proportions exhibit a common orientation.
        strength = np.clip((0.37 - truth / (visible_height**2)) / 0.29, 0, 1)
        penalty = 0.0 if prior is None else 0.11 * strength * (1 - np.cos(np.deg2rad(yaw - prior)))
        return float(1 - iou + penalty + 0.21 * err + 0.065 * abs(k - size) / max(0.2, size))

    trials = []
    for yaw in range(-180, 180, 10):
        rot = points @ rotation(yaw).T
        z = (
            bs
            + max(0.0, np.percentile(rot[rot[:, 1] < max(0.04, rot[:, 1].min() + 0.005), 2], 80))
            * size
        )
        # Align the upper support independently of lower occlusions.
        for anchor in (center, (xs.min() + xs.max()) * 0.5):
            x = anchor - rot[:, 0].mean() * visible_height
            guess = np.array([x, yaw, z, min(z * 1.3, size)])
            trials.append((score(guess), guess))
    solutions = []
    for _, state in sorted(trials, key=lambda p: p[0])[:3]:
        steps = [visible_height * 0.055, 8.0, bs * 0.042, size * 0.035]
        simplex = np.vstack([state, state + np.diag(steps)])
        result = minimize(
            score,
            state,
            method="Nelder-Mead",
            options={"initial_simplex": simplex, "maxiter": 55, "xatol": 0.005},
        )
        solutions.append((result.fun, result.x))
    loss, (u, yaw, z, k) = min(solutions, key=lambda p: p[0])
    if loss >= 2.0:
        raise ValueError("No valid grounded placement for this subject")
    x = (u - width * 0.5) * z / f
    return {
        "x": float(x),
        "z": float(-z),
        "yaw": float(yaw),
        "height": float(k),
        "loss": float(loss),
    }


def transform(mesh, pose):
    pos = mesh.vertices @ rotation(pose["yaw"]).T * pose["height"]
    pos[:, 0] += pose["x"]
    pos[:, 2] += pose["z"]
    pos[:, 1] -= pos[:, 1].min()
    return pos
