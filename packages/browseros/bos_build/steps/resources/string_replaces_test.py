#!/usr/bin/env python3
"""Tests for branding string replacements against a mock checkout."""

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import cast

from .string_replaces import StringReplacesModule, apply_string_replacements_impl
from ...core.context import Context
from ...core.step import ValidationError
from ...lib.testing import MockBrowserOSRoot, MockChromium, make_context


class ApplyStringReplacementsTest(unittest.TestCase):
    def setUp(self):
        self._chromium_tmp = tempfile.TemporaryDirectory()
        self._root_tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._chromium_tmp.cleanup)
        self.addCleanup(self._root_tmp.cleanup)
        self.chromium = MockChromium(Path(self._chromium_tmp.name))
        self.root = MockBrowserOSRoot(Path(self._root_tmp.name))
        self.ctx = make_context(self.chromium, self.root)

    def test_rebrands_target_files(self):
        self.chromium.with_branding_files()

        self.assertTrue(apply_string_replacements_impl(self.ctx))

        content = (
            self.chromium.src / "chrome" / "app" / "chromium_strings.grd"
        ).read_text()
        self.assertNotIn("Google Chrome", content)
        self.assertNotIn("Chromium", content)
        self.assertIn(self.ctx.product.display_name, content)
        self.assertIn(
            f"The {self.ctx.product.display_name} Authors. All rights reserved.",
            content,
        )

    def test_google_play_is_preserved(self):
        self.chromium.with_branding_files()

        self.assertTrue(apply_string_replacements_impl(self.ctx))

        content = (
            self.chromium.src / "chrome" / "app" / "chromium_strings.grd"
        ).read_text()
        self.assertIn("Google Play", content)
        self.assertNotIn(f"{self.ctx.product.display_name} Play", content)

    def test_both_target_files_are_processed(self):
        self.chromium.with_branding_files()

        self.assertTrue(apply_string_replacements_impl(self.ctx))

        grdp = (
            self.chromium.src / "chrome" / "app" / "settings_chromium_strings.grdp"
        ).read_text()
        self.assertNotIn("Google Chrome", grdp)
        self.assertIn(self.ctx.product.display_name, grdp)

    def test_missing_target_file_is_tolerated(self):
        self.chromium.add_file(
            "chrome/app/chromium_strings.grd", "<grit>Google Chrome</grit>\n"
        )
        # settings_chromium_strings.grdp intentionally absent

        self.assertTrue(apply_string_replacements_impl(self.ctx))

        content = (
            self.chromium.src / "chrome" / "app" / "chromium_strings.grd"
        ).read_text()
        self.assertIn(self.ctx.product.display_name, content)

    def test_incremental_build_updates_previous_product_name(self):
        for relative_path in (
            "chrome/app/chromium_strings.grd",
            "chrome/app/settings_chromium_strings.grdp",
        ):
            target = self.chromium.add_file(relative_path, "")
            target.write_text(
                '<message name="IDS_PRODUCT_NAME">GensideAI</message>\n',
                encoding="utf-8",
            )
            self.assertTrue(apply_string_replacements_impl(self.ctx))
            expected = (
                f'<message name="IDS_PRODUCT_NAME">'
                f'{self.ctx.product.display_name}</message>\n'
            )
            self.assertEqual(target.read_text(encoding="utf-8"), expected)
            self.assertTrue(apply_string_replacements_impl(self.ctx))
            self.assertEqual(target.read_text(encoding="utf-8"), expected)

    def test_all_targets_missing_still_succeeds(self):
        self.assertTrue(apply_string_replacements_impl(self.ctx))

    def test_non_target_files_untouched(self):
        self.chromium.with_branding_files()
        other = self.chromium.add_file(
            "chrome/app/google_chrome_strings.grd", "<grit>Chromium</grit>\n"
        )

        self.assertTrue(apply_string_replacements_impl(self.ctx))

        self.assertEqual(other.read_text(), "<grit>Chromium</grit>\n")

    def test_browserclaw_context_rebrands_to_browseros_neo(self):
        self.chromium.with_branding_files()
        ctx = make_context(self.chromium, self.root, product="browserclaw")

        self.assertTrue(apply_string_replacements_impl(ctx))

        content = (
            self.chromium.src / "chrome" / "app" / "chromium_strings.grd"
        ).read_text()
        self.assertIn("BrowserOS neo", content)
        self.assertNotIn("BrowserClaw", content)

    def test_windows_publisher_uses_company_name_in_fresh_and_incremental_builds(self):
        source = self.chromium.add_file("chrome/app/chromium_strings.grd", "")
        for old_value in (
            "The Chromium Authors",
            f"{self.ctx.product.display_name} Software Inc",
        ):
            with self.subTest(old_value=old_value):
                message = (
                    '<message name="IDS_ABOUT_VERSION_COMPANY_NAME" desc="Company">\n'
                    "  {}\n"
                    "</message>\n"
                )
                source.write_text(message.format(old_value), encoding="utf-8")
                expected = message.format(self.ctx.product.company_full_name)

                self.assertTrue(apply_string_replacements_impl(self.ctx))
                self.assertEqual(source.read_text(encoding="utf-8"), expected)
                self.assertTrue(apply_string_replacements_impl(self.ctx))
                self.assertEqual(source.read_text(encoding="utf-8"), expected)

    def test_customize_labels_share_product_text_and_are_idempotent(self):
        source = self.chromium.add_file(
            "chrome/app/chromium_strings.grd", ""
        )
        source.write_text(
            '<grit><messages>\n'
            '  <message name="IDS_NTP_CUSTOMIZE_BUTTON_LABEL" desc="Button">\n'
            '    Customize Chromium\n'
            '  </message>\n'
            '  <message name="IDS_NTP_CUSTOMIZE_BUTTON_LABEL" desc="Testing">'
            'Customize GensideAI for Testing</message>\n'
            '  <message name="IDS_SIDE_PANEL_CUSTOMIZE_CHROME_TITLE">'
            'Customize GensideAI</message>\n'
            '  <message name="IDS_OTHER">Customize Chromium</message>\n'
            '</messages></grit>\n',
            encoding="utf-8",
        )

        self.assertTrue(apply_string_replacements_impl(self.ctx))
        first = source.read_text(encoding="utf-8")
        self.assertEqual(first.count(f"自定义{self.ctx.product.display_name}"), 3)
        self.assertIn(
            '<message name="IDS_OTHER">Customize '
            f'{self.ctx.product.display_name}</message>',
            first,
        )
        self.assertTrue(apply_string_replacements_impl(self.ctx))
        self.assertEqual(first, source.read_text(encoding="utf-8"))

    def test_customize_labels_preserve_other_product_behavior(self):
        source = self.chromium.add_file(
            "chrome/app/chromium_strings.grd", ""
        )
        source.write_text(
            '<message name="IDS_NTP_CUSTOMIZE_BUTTON_LABEL">'
            'Customize Chromium</message>\n'
            '<message name="IDS_SIDE_PANEL_CUSTOMIZE_CHROME_TITLE">'
            'Customize Chromium</message>\n',
            encoding="utf-8",
        )
        ctx = make_context(self.chromium, self.root, product="browserclaw")

        self.assertTrue(apply_string_replacements_impl(ctx))
        content = source.read_text(encoding="utf-8")
        self.assertEqual(content.count("Customize BrowserOS neo"), 2)
        self.assertNotIn("自定义", content)


class StringReplacesModuleValidateTest(unittest.TestCase):
    def test_missing_chromium_src_raises_validation_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            ctx = cast(
                Context, SimpleNamespace(chromium_src=Path(tmp) / "missing")
            )
            with self.assertRaises(ValidationError):
                StringReplacesModule().validate(ctx)


if __name__ == "__main__":
    unittest.main()
