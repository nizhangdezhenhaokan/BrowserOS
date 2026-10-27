#!/usr/bin/env python3
"""Exercise the bundled packages and driver without network or a database."""

import importlib.metadata
import io
import json
import sys
from pathlib import Path

import fastapi
import dotenv
import exceptiongroup
import httptools
import openai
import psycopg2
import uvicorn
import watchfiles
import websockets
import yaml
from bs4 import BeautifulSoup
from fastapi.testclient import TestClient
from lxml import etree
from markdownify import markdownify
from playwright.sync_api import sync_playwright
from pydantic import BaseModel


def main() -> None:
    runtime = Path(sys.executable).parent.resolve()
    packages = runtime / "Lib/site-packages"
    for path in sys.path:
        assert Path(path).resolve().is_relative_to(runtime), path
    assert sys.version_info[:3] == (3, 12, 6)
    assert sys.flags.isolated == 1
    assert dotenv.dotenv_values(stream=io.StringIO("BUNDLED_VALUE=42\n")) == {
        "BUNDLED_VALUE": "42"
    }
    assert yaml.safe_load("value: 42\n") == {"value": 42}
    assert exceptiongroup.ExceptionGroup("probe", [ValueError("probe")]).exceptions
    assert callable(httptools.HttpRequestParser)
    assert callable(watchfiles.watch)
    assert websockets.__version__

    class Payload(BaseModel):
        value: int

    app = fastapi.FastAPI()

    @app.get("/probe")
    def probe():
        return Payload(value=42)

    with TestClient(app) as client:
        assert client.get("/probe").json() == {"value": 42}
    uvicorn.Config(app, host="127.0.0.1", port=0)
    with openai.OpenAI(api_key="offline-probe", base_url="http://127.0.0.1:9"):
        pass
    assert BeautifulSoup("<p>bundled</p>", "lxml").p.text == "bundled"
    assert etree.fromstring(b"<probe>42</probe>").text == "42"
    assert "bundled" in markdownify("<b>bundled</b>")
    assert psycopg2.extensions.adapt(42).getquoted() == b"42"

    driver = packages / "playwright/driver/node.exe"
    assert driver.is_file(), driver
    # Start the bundled driver only; no browser is launched or downloaded.
    with sync_playwright() as playwright:
        assert playwright.chromium.name == "chromium"

    versions = {
        name: importlib.metadata.version(name)
        for name in (
            "fastapi",
            "uvicorn",
            "openai",
            "playwright",
            "beautifulsoup4",
            "markdownify",
            "lxml",
            "psycopg2-binary",
            "pydantic-core",
            "python-dotenv",
            "PyYAML",
            "exceptiongroup",
            "httptools",
            "watchfiles",
            "websockets",
        )
    }
    for module in (fastapi, openai, psycopg2, uvicorn):
        assert Path(module.__file__).resolve().is_relative_to(packages)
    print(
        json.dumps(
            {
                "python": sys.version.split()[0],
                "executable": sys.executable,
                "isolated": sys.flags.isolated,
                "packages": versions,
                "playwright_driver": str(driver),
                "smoke": "passed",
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
