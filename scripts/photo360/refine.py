"""Use original evidence only on supported, visible patches of the mesh."""

import cv2 as cv
import numpy as np
from scipy import sparse


def detail(mesh, colors, photo, normals, labels, group, focal, horizon, eye):
    _h, w = labels.shape
    # Integrate fine slopes of the observed normals inside each mask.
    mask = np.isin(labels, group)
    x, y, a, b = cv.boundingRect(mask.astype("uint8"))
    roi = np.s_[y : y + b, x : x + a]
    valid = mask[roi]
    n = normals[roi].astype("f") - 127.5
    n[:, :, 0] *= -1
    ray_x = (np.arange(a) + x - w * 0.5) / focal
    ray_y = (horizon - y - np.arange(b)) / focal
    dot = n[:, :, 2] - n[:, :, 0] * ray_x[None, :] - n[:, :, 1] * ray_y[:, None]
    edge = cv.morphologyEx(labels[roi].astype("f"), cv.MORPH_GRADIENT, np.ones((3, 3), "uint8")) > 0
    valid = valid & (dot > 23) & ~edge
    if not valid.any() or min(a, b) < 16:
        return colors, 0
    radius = max(3, round(b * 0.017))

    def highpass(v):
        smooth = cv.GaussianBlur((v * valid).astype("f"), (0, 0), radius)
        confidence = cv.GaussianBlur(valid.astype("f"), (0, 0), radius)
        return np.clip(v - smooth / np.maximum(0.15, confidence), -1.6, 1.6) * valid

    sx = highpass(n[:, :, 0] / np.maximum(dot, 22))
    sy = highpass(-n[:, :, 1] / np.maximum(dot, 22))
    rhs = -(np.gradient(sx, axis=1) + np.gradient(sy, axis=0)).astype("f")
    relax = np.zeros_like(rhs)
    stencil = np.array([[0, 1, 0], [1, 0, 1], [0, 1, 0]], "f")
    for _ in range(72):
        relax = (cv.filter2D(relax, -1, stencil) + rhs) * valid / 4.012
    # Rasterize the closest depth envelope of the actual fitted mesh.
    p = np.asarray(mesh.vertices)
    px, py, pz = p.T
    z = -pz
    u = focal * px / z + w / 2 - x
    v = focal * (eye - py) / z + horizon - y
    ix, iy = np.clip(u.astype(int), 0, a - 1), np.clip(v.astype(int), 0, b - 1)
    inside = (u > 0) & (u < a - 1) & (v > 0) & (v < b - 1)
    depth = np.full((b, a), np.inf, "f")
    np.minimum.at(depth, (iy[inside], ix[inside]), z[inside])
    near = cv.erode(depth, np.ones((7, 7), "uint8"))[iy, ix]
    view = ([0, eye, 0] - p) / z[:, None]
    facing = np.sum(mesh.vertex_normals * view, axis=1)
    conf = inside * np.clip((facing - 0.12) * 2, 0, 1) * np.clip(1.7 - (z - near) * 55, 0, 1)
    conf *= np.clip(cv.distanceTransform(valid.astype("uint8"), cv.DIST_L2, 5)[iy, ix] / 6, 0, 1)
    actual = photo[roi][iy, ix].astype("f")
    color_distance = np.mean(np.abs(actual - colors), axis=1)
    conf *= np.clip((135 - color_distance) / 90, 0, 1)
    # Displace along original rays with a smooth cutoff at boundaries.
    offset = np.clip(relax[iy, ix] * z / focal, -0.013, 0.013) * conf
    edges = mesh.edges_unique
    adj = sparse.csr_matrix((np.ones(len(edges)), edges.T), shape=(len(p), len(p)))
    adj = adj + adj.T
    inv = 1 / np.maximum(1, np.asarray(adj.sum(axis=1)).ravel())
    for _ in range(3):
        offset = 0.42 * offset + 0.58 * (adj @ offset) * inv
    offset *= np.clip(py / 0.06, 0, 1)
    q = p - view * offset[:, None]
    # Reduce the amplitude if it would flip a triangle.
    f = mesh.faces
    for _ in range(6):
        normal = np.cross(q[f[:, 1]] - q[f[:, 0]], q[f[:, 2]] - q[f[:, 0]])
        bad = np.sum(normal * mesh.face_normals, axis=1) <= 0
        if not bad.any():
            break
        affected = np.unique(f[bad])
        offset[affected] *= 0.28
        q = p - view * offset[:, None]
    else:
        q = p
        offset[:] = 0
    mesh.vertices = q
    mix = (0.72 * conf * np.clip((95 - color_distance) / 60, 0, 1))[:, None]
    return colors + mix * (actual - colors), int((np.abs(offset) > 0.00025).sum())
