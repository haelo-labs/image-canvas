"""Offline tests for the photo and prediction coordinate transforms."""

import tempfile
import unittest
from pathlib import Path

from PIL import Image, UnidentifiedImageError
from prepare import align, frame, source


class PrepareTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)

    def test_portrait_orientation_metadata_and_size_cap(self):
        exif = Image.Exif()
        exif[274] = 6  # Rotate 90 degrees clockwise.
        exif[270] = "private metadata"
        image = Image.new("L", (3000, 2000), 192)
        image.save(self.folder / "input.jpg", exif=exif, comment=b"private metadata")
        source(self.folder, "2:3")
        for file, size in [("photo.jpg", (2000, 3000)), ("source.jpg", (1536, 2304))]:
            with Image.open(self.folder / file) as photo:
                self.assertEqual(photo.size, size)
                self.assertEqual(photo.mode, "RGB")
                self.assertFalse(photo.getexif())
                self.assertNotIn("comment", photo.info)

    def test_square_with_odd_padding_repeats_the_nearest_edge(self):
        image = Image.new("RGB", (81, 81), "red")
        image.paste("blue", (41, 0, 81, 81))
        image.save(self.folder / "input.jpg", quality=100)
        source(self.folder, "3:2")
        with Image.open(self.folder / "source.jpg") as padded:
            self.assertEqual(padded.size, (123, 82))
            self.assertGreater(padded.getpixel((0, 81))[0], 240)
            self.assertGreater(padded.getpixel((122, 81))[2], 240)
        self.assertEqual(frame((81, 81), "3:2")[1], (21, 0, 102, 81))

    def test_landscape_crops_padding_before_aligning_both_maps(self):
        Image.new("RGB", (320, 180)).save(self.folder / "input.jpg")
        source(self.folder, "4:3")
        for stage, factor in [("instances", 2), ("normals", 3)]:
            # The model added conspicuous detail only in the replicated margins.
            raw = Image.new("RGB", (320 * factor, 240 * factor), "yellow")
            raw.paste("red", (0, 30 * factor, 160 * factor, 210 * factor))
            raw.paste("blue", (160 * factor, 30 * factor, 320 * factor, 210 * factor))
            raw.save(self.folder / f"{stage}.raw.png")
            align(self.folder, "4:3", stage)
            with Image.open(self.folder / f"{stage}.png") as result:
                self.assertEqual(result.size, (2400, 1350))
                self.assertEqual(result.getchannel("G").getextrema(), (0, 0))
                if stage == "instances":
                    self.assertEqual(len(result.getcolors()), 2)
                    self.assertEqual(result.getpixel((1199, 0)), (255, 0, 0))
                    self.assertEqual(result.getpixel((1200, 0)), (0, 0, 255))
                else:
                    self.assertGreater(len(result.getcolors()), 2)

    def test_invalid_images_never_publish_outputs(self):
        Image.new("RGB", (8193, 64)).save(self.folder / "input.jpg")
        with self.assertRaises(ValueError):
            source(self.folder, "4:3")
        self.assertFalse((self.folder / "source.jpg").exists())
        Image.new("RGB", (120, 90)).save(self.folder / "input.jpg")
        source(self.folder, "4:3")
        raw = self.folder / "instances.raw.png"
        for bad in [Image.new("L", (120, 90)), Image.new("RGB", (200, 200))]:
            bad.save(raw)
            with self.assertRaises(ValueError):
                align(self.folder, "4:3", "instances")
        raw.write_bytes(b"bad")
        with self.assertRaises(UnidentifiedImageError):
            align(self.folder, "4:3", "instances")
        self.assertFalse((self.folder / "instances.png").exists())

    def test_invalid_aspects(self):
        for aspect in ("1:0", "-1:2", "11:1", "9", "2:3:4"):
            with self.assertRaises(ValueError):
                frame((250, 300), aspect)


if __name__ == "__main__":
    unittest.main()
