"""Private isolated in-memory browser document, not the live page or owner device."""
from importlib.metadata import version
import base64, hashlib, json, os, re, secrets, subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

if not __debug__ or os.name != "posix" or version("playwright") != "1.62.0":
    raise RuntimeError("Unsupported isolated cloud harness")
root = Path(__file__).resolve().parents[3]
chrome = str(Path(os.environ["KYA_CLOUD_CHROMIUM"]).resolve(strict=True))
cmd = ["node", str(root/"apps/demo/test/sdk-import-probe.mjs")]
probe = subprocess.run(cmd, capture_output=True, check=True, timeout=30)
inventory = json.loads(probe.stderr)
assert inventory["release"] == "BLOCKED"
assert len(inventory["inputs"]) == 13
assert [(r["name"], r["version"]) for r in inventory["inputs"] if not r["notices"]] == [("smart-account-kit-bindings","0.6.0")]
print("Private inventory: 13 contributing packages; 12 package-root notices; redistribution blocked.")
blob = json.loads(probe.stdout)
html, digest = blob["html"], blob["hash"]
script = re.fullmatch(r".*?<script>(.*)</script></html>", html, re.S)
assert script and base64.b64encode(hashlib.sha256(script[1].encode()).digest()).decode() == digest
url = "http://localhost:49173/" + secrets.token_hex(24)
headers = {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
           "Content-Security-Policy": "default-src 'none'; script-src 'sha256-" + digest +
            "'; connect-src 'none'; img-src data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; worker-src 'none'",
           "Permissions-Policy": "publickey-credentials-get=(), publickey-credentials-create=()",
           "Cross-Origin-Opener-Policy": "same-origin", "Referrer-Policy": "no-referrer",
           "X-Content-Type-Options": "nosniff"}
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=chrome, chromium_sandbox=True, args=["--disable-background-networking"])
    try:
        assert browser.version == "158.0.8127.0"
        ctx = browser.new_context(service_workers="block", accept_downloads=False)
        page = ctx.new_page()
        seen, errors = [], []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        def restrict(route):
            req = route.request
            seen.append((req.method, req.url))
            if len(seen) == 1 and req.url == url and req.method == "GET" and req.is_navigation_request():
                route.fulfill(status=200, headers=headers, body=html)
            else:
                route.abort()
        ctx.route("**/*", restrict)
        res = page.goto(url, wait_until="load", timeout=15000)
        assert res and res.status == 200 and res.body() == html.encode()
        assert page.evaluate("window.top === window && isSecureContext")
        assert page.locator("#result").inner_text() == "Not inspected. Native setup unavailable."
        page.get_by_role("button", name="Inspect offline profile").click()
        assert page.locator("#result").inner_text() == ("Offline SDK profile | Testnet only | "
               "A: 50000000 stroops / 17280 ledgers | B: 60000000 stroops / 17280 ledgers | "
               "No setup, approval or payment.")
        assert page.locator("#inspect").is_disabled()
        assert seen == [("GET", url)] and not errors, (seen, errors)
        ctx.close()
    finally:
        browser.close()
print("PASS: nonshipping SDK import, no live adapter")
