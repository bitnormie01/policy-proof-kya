"""Offline browser proof for the public fee address UI only; no SDK, RPC or credentials."""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[3]
browser_dir = root / "apps/demo/browser"
source = """
import { createFeeAddressHandoff } from './fee-address-handoff.ts';
const address = 'G' + 'A'.repeat(55);
const wrong = 'G' + 'B'.repeat(55);
const ctrl = new AbortController();
const next = document.querySelector('#next');
const ui = createFeeAddressHandoff(confirmed => { next.disabled = !confirmed; }, ctrl.signal);
document.querySelector('#panel').append(ui.panel);
document.querySelector('#show').onclick = () => { ui.show(address); };
document.querySelector('#cancel').onclick = () => { ctrl.abort(); next.disabled = true; };
globalThis.check = () => [ui.approvedFor(address),ui.approvedFor(wrong)];
"""
bundle = subprocess.run(
    [str(browser_dir/"../node_modules/.bin/esbuild"), "--bundle", "--loader=ts", "--sourcefile=fixture.ts",
     "--format=iife", "--platform=browser"],
    input=source, text=True, capture_output=True, check=True, timeout=35, cwd=browser_dir,
).stdout
assert "</script" not in bundle.lower()
digest = base64.b64encode(hashlib.sha256(bundle.encode("utf-8")).digest()).decode("ascii")
url = "http://localhost:49173/fee-ui-offline"
html = """<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
<div id="panel"></div><button id="show">Show</button><button id="next" disabled>Fund fixture</button>
<button id="cancel">Cancel fixture</button><label>Throwaway copy check <textarea id="copy-target"></textarea></label><script>""" + bundle + "</script>"
with sync_playwright() as p:
    options = dict(headless=True, chromium_sandbox=True, args=["--disable-dev-shm-usage", "--disable-background-networking"])
    if "KYA_CLOUD_CHROMIUM" in os.environ:
        options["executable_path"] = str(Path(os.environ["KYA_CLOUD_CHROMIUM"]).resolve(strict=True))
    with p.chromium.launch(**options) as browser:
        context = browser.new_context(service_workers="block")
        seen = []
        def serve(route):
            seen.append(route.request.url)
            if route.request.url == url and route.request.is_navigation_request() and len(seen) == 1:
                route.fulfill(
                    status=200, content_type="text/html", body=html,
                    headers={"Content-Security-Policy": f"default-src 'none'; script-src 'sha256-{digest}'; connect-src 'none'; img-src data:",
                             "Permissions-Policy": "publickey-credentials-create=(), publickey-credentials-get=()"},
                )
            else:
                route.abort()
        context.route("**/*",serve)
        page = context.new_page()
        page.goto(url)
        pane = page.get_by_role("group",name="Public Testnet fee account")
        assert not pane.is_visible()
        page.locator("#show").click()
        fee = page.get_by_role("textbox",name="Fee address (public):")
        assert fee.input_value() == "G" + "A" * 55 and not fee.is_editable()
        assert page.locator("#next").is_disabled()
        assert page.evaluate("check()") == [False,False]
        page.get_by_role("button",name="Select fee address (then Ctrl+C)").click()
        assert fee.evaluate("e => [e.selectionStart,e.selectionEnd]") == [0,56]
        page.keyboard.press("Control+c")
        target = page.locator("#copy-target")
        target.focus()
        page.keyboard.press("Control+v")
        assert target.input_value() == "G" + "A" * 55
        page.set_viewport_size({"width":480,"height":720})
        selector = page.get_by_role("button",name="Select fee address (then Ctrl+C)")
        selector.focus()
        page.keyboard.press("Enter")
        assert fee.evaluate("e => e === document.activeElement && e.selectionStart === 0 && e.selectionEnd === 56")
        check = page.get_by_role("checkbox")
        check.evaluate("e => { e.checked=true; e.dispatchEvent(new Event('change')); e.checked=false; }")
        assert page.locator("#next").is_disabled() and page.evaluate("check()") == [False,False]
        check.click()
        assert page.locator("#next").is_enabled() and page.evaluate("check()") == [True,False]
        check.click()
        assert page.locator("#next").is_disabled() and page.evaluate("check()") == [False,False]
        check.click()
        page.locator("#cancel").click()
        assert check.is_disabled() and page.locator("#next").is_disabled()
        assert page.evaluate("check()") == [False,False]
        assert fee.input_value() == "G" + "A" * 55
        page.get_by_role("button",name="Select fee address (then Ctrl+C)").click()
        assert fee.evaluate("e => [e.selectionStart,e.selectionEnd]") == [0,56]
        assert seen == [url]
print(json.dumps({"offlineFeeUi":"passed","externalRequests":0,"nativeActions":0}))
