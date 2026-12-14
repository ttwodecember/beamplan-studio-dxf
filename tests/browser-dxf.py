"""Chromium end-to-end smoke check; requires Python Playwright and Chromium."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from functools import partial
from threading import Thread
from playwright.sync_api import sync_playwright, expect
import os

root = Path(__file__).resolve().parents[1]
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(root)))
Thread(target=server.serve_forever, daemon=True).start()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH") or None, args=["--no-sandbox"])
        page = b.new_page(viewport={"width": 1360, "height": 900})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(f"http://127.0.0.1:{server.server_port}/")
        page.locator("#open-import").click()
        page.locator("#file").set_input_files(str(root / "examples/synthetic-plan.dxf"))
        page.locator("#import-form button[type=submit]").click()
        expect(page.locator("#cad-settings")).to_be_visible()
        expect(page.locator("#cad-unit")).to_have_value("mm")
        page.locator("[name=beamMode]").select_option("centerlines")
        page.locator("#import-form button[type=submit]").click()
        expect(page.locator("#source-name")).to_have_text("synthetic-plan.dxf")
        expect(page.locator("#import-dialog")).not_to_be_visible()
        page.locator("#open-import").click()
        page.locator("#file").set_input_files({"name":"blocked.dwg","mimeType":"application/octet-stream","buffer":b"AC1032"})
        page.locator("#import-form button[type=submit]").click()
        expect(page.locator("#import-error")).to_contain_text("DXF")
        assert not errors, errors
        print("PASS: Chromium opened ASCII DXF, detected mm, applied centerlines, and refused DWG.")
finally:
    server.shutdown()
