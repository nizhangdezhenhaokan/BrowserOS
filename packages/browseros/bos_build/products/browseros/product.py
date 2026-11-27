#!/usr/bin/env python3
"""BrowserOS — the flagship product."""

from pathlib import Path

from ...core.products import (
    BROWSEROS_AGENT_EXTENSION_ID,
    ProductDescriptor,
)
from ..server_binaries import ServerBundle, SignSpec

BROWSEROS_PRODUCT = ProductDescriptor.define(
    id="browseros",
    display_name="智慧小财神",
    # Input branding still present in incremental Chromium workspaces.
    previous_display_names=("GensideAI",),
    artifact_prefix="智慧小财神",
    company="陕西思极科技有限公司",
    windows_installer_guid="{74ef5555-2e13-4da4-a4df-a0b629c9b5ca}",
    summary="智慧小财神",
    description="基于Chromium构建的AI浏览器.",
    required_extensions=(
        (BROWSEROS_AGENT_EXTENSION_ID, "BrowserOS agent"),
    ),
)

BROWSEROS_SERVER_BUNDLE = ServerBundle(
    id="browseros-server",
    name="BrowserOS Server",
    product_ids=("browseros",),
    chromium_output_root="BrowserOSServer",
    local_resources_root=Path("resources/binaries/browseros_server"),
    chromium_resources_root=Path("chrome/browser/browseros/server/resources"),
    macos_bundle_resources_root=Path(
        "Contents/Resources/BrowserOSServer/default/resources"
    ),
    windows_bundle_resources_root=Path("BrowserOSServer/default/resources"),
    macos_binaries={
        "browseros_server": SignSpec(
            "browseros_server", "runtime", "browseros-executable-entitlements.plist"
        ),
        "bun": SignSpec("bun", "runtime", "browseros-executable-entitlements.plist"),
        "rg": SignSpec("rg", "runtime"),
    },
    windows_binaries=("browseros_server.exe",),
    source_builder="bun",
    source_component="server",
    runtime_binary_name="browseros_server",
)
