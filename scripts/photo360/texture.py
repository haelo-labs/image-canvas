"""Static visibility-weighted projection from cardinal turntable cameras."""

import numpy as np
from scipy import sparse
from scipy.ndimage import maximum_filter
from volume import normalized, sections


def cast(mesh, views):
    vertices = np.array(mesh.vertices)
    x, y, z = vertices.T
    normal = mesh.vertex_normals.copy()
    # Stabilize incidence weights across small relief, retaining silhouettes.
    edges = mesh.edges_unique
    adj = sparse.csr_matrix((np.ones(len(edges)), edges.T), shape=(len(vertices), len(vertices)))
    adj = adj + adj.T
    inv = 1 / np.maximum(1, np.asarray(adj.sum(axis=1)))
    for _ in range(6):
        normal = 0.25 * normal + 0.75 * (adj @ normal) * inv
    normal /= np.maximum(0.0001, np.linalg.norm(normal, axis=1, keepdims=True))
    nx, _, nz = normal.T
    resolution = 400
    shape = sections(normalized(views, resolution))
    rows = np.clip(np.round((1 - y) * resolution + 2.5).astype(int), 0, resolution + 5)
    compact, cx, rx, cz, rz = [a[rows] for a in shape]
    # At curved surfaces adjacent photographs contain duplicate features
    # near their rims. Assign one angular sector to each projection.
    tx = (x * resolution - cx) / np.maximum(rx, 2)
    tz = (z * resolution - cz) / np.maximum(rz, 2)
    angular = np.sqrt(tx**2 + tz**2)
    vx = tx / np.maximum(0.01, angular)
    vz = tz / np.maximum(0.01, angular)
    total = np.zeros((len(y), 1))
    out = np.zeros_like(vertices)
    for i, (lateral, depth, angle) in enumerate(
        ((x, z, nz), (z, -x, -nx), (x, -z, -nz), (z, x, nx))
    ):
        v = views[i]
        h, w = v.alpha.shape
        span = np.mean([a.alpha.shape[1] / a.alpha.shape[0] for a in views[i % 2 :: 2]])
        u = np.clip((0.5 + lateral / span) * w, 0, w - 1)
        t = np.clip((1 - y) * h, 0, h - 1)
        # Per-camera surface visibility from the local depth envelope.
        px, py = (u * 0.35).astype(int), (t * 0.35).astype(int)
        buf = np.full((py.max() + 1, px.max() + 1), -10.0, np.float32)
        np.maximum.at(buf, (py, px), depth)
        gap = maximum_filter(buf, size=3)[py, px] - depth
        visible = np.exp(-np.maximum(0, gap - 0.014) * 86.0)
        factor = np.clip((compact - 0.15) / 0.60, 0, 1)
        if i % 2 == 0:
            # Follow the circumference towards the seam between sectors.
            u = np.clip(u - vx * factor * rx / resolution * h * 0.14, 0, w - 1)
        rgb = v.rgb[t.astype(int), u.astype(int)]
        a = v.alpha[t.astype(int), u.astype(int)]
        weight = (0.13 + np.maximum(0, angle)) ** 3.8 * (0.035 + 0.965 * visible) * (0.06 + a)
        front = np.clip((np.abs(vx) - 0.39) / 0.27, 0, 1)
        sector = (1 - front if i % 2 == 0 else front) * ([vz, -vx, -vz, vx][i] > 0)
        weight = (1 - factor) * weight + factor * sector
        out += rgb * weight[:, None]
        total += weight[:, None]
    return np.clip(out / total, 0, 255)
