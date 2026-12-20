"""Exact pinned SDK + native fetch from sandbox Chromium. Intercept every network request locally."""
import hashlib
import json
import os
import subprocess
from base64 import b64encode
from importlib.metadata import version
from pathlib import Path
from playwright.sync_api import sync_playwright

assert __debug__ and os.name == "posix" and version("playwright") == "1.62.0"
origin = "http://localhost:49173"
document = origin + "/" + "a" * 48
rpc = "https://soroban-testnet.stellar.org/"
friend = "https://friendbot.stellar.org/"
script = subprocess.run(["node", str(Path(__file__).with_name("setup-transport-probe.mjs"))],
                        capture_output=True, check=True, timeout=50).stdout
assert b"</script" not in script.lower() and script.isascii()
digest = b64encode(hashlib.sha256(script).digest()).decode()
items = []
bad = []
errors = []
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=str(Path(os.environ["KYA_CLOUD_CHROMIUM"]).resolve(strict=True)),
        chromium_sandbox=True, headless=True,
        args=["--disable-dev-shm-usage", "--disable-background-networking"])
    try:
        assert browser.version == "158.0.8127.0"
        ctx = browser.new_context(service_workers="block")
        ctx.add_cookies([
            {"name": "offline_fixture", "value": "must-not-leave", "url": url, "sameSite": "None", "secure": True}
            for url in (rpc,friend)
        ])
        cors = {"Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"content-type,x-client-name,x-client-version",
                "Access-Control-Allow-Methods":"POST"}
        def route(r):
            q = r.request
            if q.url == document and q.is_navigation_request():
                r.fulfill(status=200, body=b"<!doctype html><script>"+script+b"</script>", headers={
                    "Content-Type":"text/html; charset=utf-8",
                    "Content-Security-Policy":("default-src 'none'; script-src 'sha256-"+digest+
                                               "'; connect-src "+rpc+" "+friend),
                    "Permissions-Policy":"publickey-credentials-create=(), publickey-credentials-get=()",
                })
                return
            here = q.url == rpc or q.url.startswith(friend+"?addr=")
            if q.method == "OPTIONS" and here:
                r.fulfill(status=204, headers=cors)
                return
            if q.method != "POST" or not here:
                bad.append("unexpected network request")
                r.abort()
                return
            h = q.all_headers()
            if ("cookie" in h or "referer" in h or h.get("x-client-name") != "js-stellar-sdk" or
                    h.get("x-client-version") != "17.4.0" or h.get("origin") != origin):
                bad.append("unexpected request headers")
            if q.url == rpc:
                d = q.post_data_json
                meth = d["method"]
                items.append(meth)
                assert h["content-type"] == "application/json"
                if meth == "getHealth":
                    r.fulfill(status=200, headers=cors, json={"jsonrpc":"2.0","id":1,"result":{"status":"healthy"}})
                elif meth == "getNetwork":
                    r.fulfill(status=200, headers=cors,
                              json={"jsonrpc":"2.0","id":1,"result":{"oversized":"A"*66000}})
                else:
                    r.fulfill(status=503, headers=cors, json={"untrusted":"mock remote error"})
                return
            assert not q.post_data and "content-type" not in h
            items.append("friendbot")
            if items.count("friendbot") == 2:
                r.fulfill(status=307, headers={**cors, "Location":friend+"redirect-must-not-arrive"})
            else:
                r.fulfill(status=503, headers=cors, json={"untrusted":"mock remote error"})
        ctx.route("**/*",route)
        page = ctx.new_page()
        page.on("pageerror",lambda _: errors.append("browser error"))
        page.goto(document,timeout=10000)
        tested = page.evaluate("""() => Promise.race([globalThis.transportProbe(),
            new Promise((_, reject) => setTimeout(() => reject(new Error("offline probe timeout")), 25000))])""")
        assert len(tested) == 18 and all(tested.values()), tested
        assert items == ["getHealth","getNetwork","sendTransaction","friendbot","friendbot"], items
        assert not bad and not errors,(bad,errors)
    finally:
        browser.close()
print("PASS: pinned browser setup transport fences one write and rejects every post-stop dispatch")
