"""Small deterministic tests without photographs, model weights, or network access."""

import unittest

import cv2 as cv
import numpy as np
from build import source_silhouettes
from pose import transform
from regions import cluster, spatially_separate, subjects
from texture import cast
from volume import choose_key, field, split_grid, surface


def grid(rows):
    # Analytic orthographic projections of ellipsoids. End views contain
    # information about depth that is absent from both side views.
    tiles = np.zeros((len(rows) * 160, 640, 3), np.uint8)
    tiles[:, :, 1] = 255
    for i, depth in enumerate(rows):
        for j in range(4):
            cv.ellipse(
                tiles,
                (j * 160 + 80, i * 160 + 80),
                (depth if j % 2 else 50, 64),
                0,
                0,
                360,
                (178, 80, 40),
                -1,
            )
    return tiles


class GeometryTest(unittest.TestCase):
    def test_source_silhouettes_follow_group_order_and_bound_the_edit_raster(self):
        labels = np.array([[8, 0, 7], [7, 4, 5]], np.int32)
        mask = source_silhouettes(labels, [[8, 4], [7]])
        # The middle run crosses the row boundary, and ungrouped labels stay background.
        self.assertEqual(mask, {"width": 3, "height": 2, "runs": [17, 16, 34, 17, 16]})
        large = np.repeat(np.repeat(labels, 400, axis=0), 400, axis=1)
        mask = source_silhouettes(large, [[8, 4], [7]])
        self.assertEqual((mask["width"], mask["height"]), (704, 469))
        runs = np.array(mask["runs"])
        ids = np.repeat(runs % 16, runs // 16).reshape(469, 704)
        np.testing.assert_array_equal(ids[[100, 350]][:, [100, 350, 600]], [[1, 0, 2], [2, 1, 0]])

    def test_end_views_change_depth_and_retain_closed_surfaces(self):
        shapes = []
        for row in split_grid(grid([22, 54]), 2):
            mesh = surface(field(row, 112), 112)
            self.assertTrue(mesh.is_volume)
            self.assertEqual(mesh.body_count, 1)
            self.assertTrue(np.all(np.isfinite(mesh.vertices)))
            self.assertTrue(np.all(np.isfinite(cast(mesh, row))))
            self.assertAlmostEqual(mesh.extents[1], 1, delta=0.035)
            shapes.append(mesh.extents)
        # Expected axis lengths are the ratios of the ellipse radii.
        for shape, depth in zip(shapes, [22, 54], strict=True):
            self.assertAlmostEqual(shape[2], depth / 64, delta=0.035)
            self.assertAlmostEqual(shape[0], 50 / 64, delta=0.035)

    def test_transform_keeps_nonzero_volume_and_ground_contact(self):
        row = split_grid(grid([34]), 1)[0]
        mesh = surface(field(row, 92), 92)
        initial = mesh.volume
        mesh.vertices = transform(mesh, {"x": -2, "z": -4, "yaw": 110, "height": 1.4})
        self.assertAlmostEqual(mesh.bounds[0, 1], 0)
        self.assertAlmostEqual(mesh.volume, initial * 1.4**3, places=5)

    def test_same_palette_can_identify_distant_instances(self):
        for color in [(255, 32, 12), (21, 68, 217)]:
            labels = np.zeros((260, 390, 3), np.uint8)
            cv.ellipse(labels, (83, 157), (56, 62), 0, 0, 360, color, -1)
            cv.ellipse(labels, (290, 157), (48, 62), 0, 0, 360, color, -1)
            ids = spatially_separate(cluster(labels))
            groups, mask = subjects(ids)
            self.assertEqual(len(groups), 2)
            self.assertTrue(mask[157, 83] and mask[157, 290])
            self.assertFalse(mask[90, 189])

    def test_subject_color_survives_screen_selection(self):
        for name, channel in [("green", 1), ("blue", 2), ("red", 0)]:
            rgb = np.full((160, 160, 3), 10, np.uint8)
            rgb[..., channel] = 220
            screen = choose_key(rgb)
            self.assertNotIn(name, screen)
            bg = bytes.fromhex(screen.split("#")[1][:6])
            sheet = grid([36])
            background = sheet[..., 1] == 255
            sheet[background] = list(bg)
            sheet[~background] = rgb[0, 0]
            row = split_grid(sheet, 1)[0]
            for view in row:
                np.testing.assert_array_equal(view.rgb[40, 35], rgb[0, 0])

    def test_multiple_low_wide_subjects(self):
        labels = np.zeros((300, 500), np.int32)
        labels[187:253, 20:221] = 1
        labels[188:251, 270:479] = 2
        groups, _ = subjects(labels)
        self.assertEqual(groups, [[1], [2]])

    def test_empty_sheet_is_rejected(self):
        blank = grid([30])
        blank[:] = [0, 255, 0]
        with self.assertRaises(ValueError):
            split_grid(blank, 1)

    def test_empty_segmentation_does_not_invent_subjects(self):
        labels = np.zeros((170, 260), np.int32)
        groups, mask = subjects(labels)
        self.assertFalse(groups)
        self.assertFalse(mask.any())


if __name__ == "__main__":
    unittest.main()
