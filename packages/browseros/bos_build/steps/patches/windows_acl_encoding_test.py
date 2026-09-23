#!/usr/bin/env python3
"""Regression tests for locale-safe Windows ACL setup."""

import unittest

from ...lib.paths import get_package_root


PATCH = (
    get_package_root()
    / "chromium_patches"
    / "testing/scripts/common.py"
)


class WindowsAclEncodingPatchTest(unittest.TestCase):
    def test_icacls_output_uses_windows_encoding_with_replacement(self) -> None:
        patch = PATCH.read_text(encoding="utf-8")

        self.assertIn("+                                            encoding='mbcs',", patch)
        self.assertIn("+                                            errors='replace')", patch)
        self.assertIn("-                                            universal_newlines=True)", patch)


if __name__ == "__main__":
    unittest.main()
