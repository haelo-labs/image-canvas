"""Soft projected shadows from subject geometry, independent of orbit angle."""

import cv2 as cv
import numpy as np
import trimesh
from PIL import Image


def shadow_mesh(mesh):
    xyz = np.asarray(mesh.vertices)
    y = xyz[:, 1:2]
    h = max(0.01, float(y.max()))
    xz = xyz[:, [0, 2]]
    projected = xz + y * np.array([-0.65, 0.32])
    low = np.minimum(projected.min(0), xz.min(0)) - h * 0.17
    high = np.maximum(projected.max(0), xz.max(0)) + h * 0.17
    n = 448

    def layer(data, select, radius):
        buf = np.zeros((n, n), "f")
        u, v = np.rint((data[select] - low) / (high - low) * (n - 1)).astype(int).T
        buf[v, u] = 1
        buf = cv.dilate(buf, np.ones((4, 4), "f"))
        return cv.GaussianBlur(buf, (0, 0), radius)

    # Separate tight contact occlusion and light projected from above.
    tight = layer(xz, y[:, 0] < 0.05 * h, 3)
    broad = layer(xz, y[:, 0] < 0.22 * h, 13)
    cast = layer(projected, y[:, 0] <= h, 5)
    alpha = np.minimum(0.62, 0.42 * tight + 0.28 * broad + 0.30 * cast)
    rgba = np.zeros((n, n, 4), "uint8")
    rgba[:, :, :3] = [16, 18, 31]
    rgba[:, :, 3] = np.rint(alpha * 255)
    material = trimesh.visual.material.PBRMaterial(
        baseColorTexture=Image.fromarray(rgba), alphaMode="BLEND", doubleSided=True
    )
    corners = np.array([[0, 0], [1, 0], [1, 1], [0, 1]])
    x, z = (low + corners * (high - low)).T
    visual = trimesh.visual.texture.TextureVisuals(uv=corners * [1, -1] + [0, 1], material=material)
    return trimesh.Trimesh(
        np.column_stack([x, np.full(4, 0.003), z]),
        [[0, 2, 1], [2, 0, 3]],
        visual=visual,
        process=False,
    )
