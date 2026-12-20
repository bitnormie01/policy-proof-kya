"""Cloud only: exact production launcher and real sandboxed Chromium; never use a local user profile."""
import hashlib
import json
import os
import re
import selectors
import subprocess
import tempfile
import time
from importlib.metadata import version
from pathlib import Path
from playwright.sync_api import sync_playwright

if not __debug__:
    raise RuntimeError("Run smoke checks without Python optimization")
root = Path(__file__).resolve().parents[3]
launcher = root / "demo-output/preview/launch.mjs"
artifact = root / "demo-output/preview/review.html"
assert version("playwright") == "1.62.0"
chrome = Path(os.environ["KYA_CLOUD_CHROMIUM"]).resolve(strict=True)
assert chrome.is_file() and os.name == "posix"

with sync_playwright() as driver:
    browser = driver.chromium.launch(executable_path=str(chrome), chromium_sandbox=True,
                                     args=["--disable-background-networking"])
    try:
        assert browser.version == "158.0.8127.0"
        ctx = browser.new_context(service_workers="block", accept_downloads=False)
        page = ctx.new_page()
        errors, blocked, seen = [], [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        job = subprocess.Popen(["node", str(launcher)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            with selectors.DefaultSelector() as sel:
                sel.register(job.stdout, selectors.EVENT_READ)
                assert sel.select(8), "Launcher did not announce URL"
                url = job.stdout.readline().strip()
            assert re.fullmatch(r"http://localhost:49173/[0-9a-f]{48}", url)
            def only_page(route):
                req = route.request
                seen.append((req.method, req.url))
                if req.method == "GET" and req.url == url and req.is_navigation_request() and len(seen) == 1:
                    route.continue_()
                else:
                    blocked.append(req.resource_type)
                    route.abort()
            ctx.route("**/*", only_page)
            response = page.goto(url, wait_until="load", timeout=10000)
            assert response is not None and response.status == 200
            assert response.body() == artifact.read_bytes()
            assert job.wait(timeout=6) == 0, "One-shot process remained running or failed"
            assert page.evaluate("window.top === window && window.isSecureContext")
            assert page.locator("#status").inner_text() == "Offline review ready. Native setup unavailable."
            fixed = ["GAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQDZ7H",
                     "GABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEJXA",
                     "GABQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQHGPC"]
            now = int(time.time()*1000)
            p = dict(version=1, network="stellar:testnet", runId="a"*32, issuedAtMs=now-50,
                     expiresAtMs=now+60000, payTo=fixed[0], cappedAgent=fixed[1], aboveCeilingAgent=fixed[2])
            data = json.dumps(p, separators=(",", ":")).encode()
            with tempfile.TemporaryDirectory() as td:
                inp = Path(td) / "public-proposal.json"
                inp.write_bytes(data)
                page.locator("#digest").fill(hashlib.sha256(data).hexdigest())
                page.locator("#proposal").set_input_files(inp)
                page.locator("#review:enabled").click(timeout=6000)
                assert fixed[0] in page.locator("#details").inner_text()
                assert "No account, receipt or payment" in page.locator("#status").inner_text()
                for name in ["Native setup unavailable", "Export public receipt unavailable"]:
                    assert page.get_by_role("button", name=name).is_disabled()
                page.locator("#cancel").click()
                assert not page.locator("#details").inner_text()
                assert page.locator("#review").is_disabled()
            assert not blocked and not errors and seen == [("GET",url)], (blocked, errors)
        finally:
            if job.poll() is None:
                job.terminate()
                try: job.wait(3)
                except subprocess.TimeoutExpired:
                    job.kill(); job.wait()
            ctx.close()
    finally:
        browser.close()
print("PASS: offline one-shot preview")
