"""Offline geometry stage. Reads an ordinary photograph and its Gemini outputs."""

import argparse
import json
import time
from pathlib import Path

import cv2 as cv
import numpy as np
import trimesh
from lighting import shadow_mesh
from pose import place, transform
from refine import detail
from regions import cluster, references, spatially_separate, subjects
from texture import cast
from volume import choose_key, field, split_grid, surface

from environment import environment


def image(file):
    bgr = cv.imread(str(file))
    if bgr is None:
        raise ValueError("Cannot read " + str(file))
    return cv.cvtColor(bgr, cv.COLOR_BGR2RGB)


def source_silhouettes(labels, groups):
    """Keep the original predicted outlines for edits, independent of the fitted meshes."""
    h, w = labels.shape
    scale = min(1.0, 704 / max(h, w))  # Match the editor's largest edit mask.
    size = (max(1, round(w * scale)), max(1, round(h * scale)))
    small = cv.resize(labels, size, interpolation=cv.INTER_NEAREST_EXACT)
    ids = np.zeros(small.shape, np.uint8)
    for i, group in enumerate(groups, 1):
        ids[np.isin(small, group)] = i
    # Row-major RLE. Low four bits hold the subject (0 = background, 1–9 = objects).
    flat = ids.ravel()
    edges = np.r_[0, np.flatnonzero(flat[1:] != flat[:-1]) + 1, flat.size]
    runs = np.diff(edges) * 16 + flat[edges[:-1]]
    return {"width": size[0], "height": size[1], "runs": runs.tolist()}


def build(args):
    start = time.monotonic()
    out = args.output
    out.mkdir(exist_ok=True, parents=True)
    colors = image(args.instances)
    h, w = colors.shape[:2]
    original = image(args.photo)
    if abs(original.shape[1] / original.shape[0] * h / w - 1) > 0.02:
        raise ValueError("Photo and maps need the same aspect ratio and crop")
    photo = cv.resize(original, (w, h), interpolation=cv.INTER_AREA)
    ratio = min(1.0, 1200 / max(w, h))
    preview = cv.resize(photo, None, fx=ratio, fy=ratio, interpolation=cv.INTER_AREA)
    cv.imwrite(str(out / "input-preview.png"), preview[:, :, ::-1])
    labels = spatially_separate(cluster(colors))
    groups, foreground = subjects(labels, args.count)
    if not groups:
        raise ValueError("Cannot identify any freestanding foreground")
    guide = references(photo, labels, groups)
    cv.imwrite(str(out / "references.png"), guide[:, :, ::-1])
    template = Path(__file__).with_name("views.txt").read_text()
    (out / "views-prompt.txt").write_text(
        template.format(rows=len(groups), cells=4 * len(groups), screen=choose_key(guide))
    )
    if args.guide_only:
        return
    if args.check_views:
        split_grid(image(args.views), len(groups))
        return
    normals = image(args.normals)
    if normals.shape != photo.shape:
        raise ValueError("Expected aligned normal and instance maps")
    views = split_grid(image(args.views), len(groups))
    focal = args.focal * h
    horizon = args.horizon * h
    eye = 1.55
    data = {
        "eye": [0, eye, 0],
        "horizon": horizon / h,
        "principalX": 0.5,
        "aspect": w / h,
        "fov": float(np.rad2deg(2 * np.arctan(h / (2 * focal)))),
        "subjects": [],
        "silhouettes": source_silhouettes(labels, groups),
    }
    objects = []
    for i, (group, row) in enumerate(zip(groups, views)):
        resolution = args.resolution
        solid = surface(field(row, resolution), resolution)
        if not solid.is_watertight:
            raise ValueError("Mesh failed closure")
        rgb = cast(solid, row)
        similar = [
            p["yaw"]
            for other, _, p in objects
            if np.max(np.abs(other.extents - solid.extents)) < 0.12
        ]
        mean = np.mean(np.exp(1j * np.deg2rad(similar))) if len(similar) >= 3 else 0
        prior = np.angle(mean, deg=True) if abs(mean) > 0.92 else None
        pose = place(
            solid, np.isin(labels, group), foreground, photo, focal, horizon, eye, rgb, prior
        )
        print(
            i, pose, len(solid.faces), "triangles", round(time.monotonic() - start, 1), flush=True
        )
        objects.append((solid, rgb, pose))
    data["target"] = [0, eye, float(np.median([p["z"] for _, _, p in objects]))]
    scene = trimesh.Scene()
    for i, (mesh, rgb, pose) in enumerate(objects):
        mesh.vertices = transform(mesh, pose)
        rgb, changed = detail(mesh, rgb, photo, normals, labels, groups[i], focal, horizon, eye)
        linear = np.where(rgb <= 10.31475, rgb / 3294.6, ((rgb / 255 + 0.055) / 1.055) ** 2.4)
        mesh.visual.vertex_colors = np.round(255 * linear).astype("uint8")
        name = "subject_" + str(i)
        scene.add_geometry(mesh, node_name=name, geom_name=name)
        shadow = "shadow_" + str(i)
        scene.add_geometry(shadow_mesh(mesh), node_name=shadow, geom_name=shadow)
        data["subjects"].append(
            {
                "name": "Subject " + str(i + 1),
                "center": mesh.bounds.mean(axis=0).tolist(),
                "height": float(mesh.extents[1]),
                "pose": pose,
                "triangles": len(mesh.faces),
                "components": mesh.body_count,
                "detailVertices": changed,
            }
        )
    env = environment(photo, normals, labels, foreground, image(args.world), focal, horizon, eye)
    for name, obj in env.items():
        material = obj.visual.material
        if name in ("sky", "ground"):
            material.image.format = "JPEG"
        obj.visual.material = trimesh.visual.material.PBRMaterial(
            baseColorTexture=material.image,
            baseColorFactor=[255, 255, 255, 255],
            metallicFactor=0,
            roughnessFactor=1,
        )
        scene.add_geometry(obj, node_name=name, geom_name=name)
    data["triangles"] = sum(len(s.faces) for s in scene.geometry.values())
    (out / "scene.glb").write_bytes(scene.export(file_type="glb", include_normals=True))
    data["seconds"] = time.monotonic() - start
    (out / "scene.json").write_text(json.dumps(data, separators=(",", ":")))
    print("Saved", data["triangles"], data["seconds"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ["photo", "instances", "normals", "world", "views", "output"]:
        parser.add_argument("--" + key, type=Path, required=key in ("photo", "instances", "output"))
    parser.add_argument("--count", type=int, default=6)
    parser.add_argument("--resolution", type=int, default=312)
    parser.add_argument("--focal", type=float, default=1.15)
    parser.add_argument("--horizon", type=float, default=0.47)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--guide-only", action="store_true")
    mode.add_argument("--check-views", action="store_true")
    args = parser.parse_args()
    if args.check_views and not args.views:
        parser.error("--check-views requires --views")
    if not args.guide_only and not args.check_views and any(p is None for p in (args.normals, args.world, args.views)):
        parser.error("Supply --normals, --world and --views or run with --guide-only")
    if not 1 <= args.count <= 9 or not 64 <= args.resolution <= 512:
        parser.error("Expected 1–9 groups and 64–512 samples along the height")
    if not 0.1 <= args.horizon <= 0.9 or not 0.1 <= args.focal <= 6:
        parser.error("Invalid lens assumptions")
    build(args)
