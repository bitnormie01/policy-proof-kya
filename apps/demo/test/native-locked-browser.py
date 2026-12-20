"""Private in-memory browser harness. No virtual/actual authenticator and no external requests."""
import hashlib, json, os, re, secrets, subprocess, time
from pathlib import Path
from importlib.metadata import version
from playwright.sync_api import sync_playwright

if not __debug__ or os.name != "posix" or version("playwright") != "1.62.0":
    raise RuntimeError("Unsupported isolated cloud harness")
root = Path(__file__).resolve().parents[3]
bundle = json.loads(subprocess.run(["node",str(root/"apps/demo/test/native-locked-probe.mjs")],
    capture_output=True,check=True,timeout=75).stdout)
a,b,c = bundle["addresses"]
csp = ("default-src 'none'; script-src 'sha256-"+bundle["hash"]+"'; connect-src 'none'; img-src data:; "
       "object-src 'none'; worker-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
headers = {"Content-Security-Policy":csp,"Permissions-Policy":"publickey-credentials-create=(), publickey-credentials-get=()",
           "Cache-Control":"no-store","Referrer-Policy":"no-referrer"}
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=str(Path(os.environ["KYA_CLOUD_CHROMIUM"]).resolve(strict=True)),
        headless=True,chromium_sandbox=True,args=["--disable-dev-shm-usage","--disable-background-networking"])
    try:
        assert re.match(r"^158\.0\.8127\.0$",browser.version)
        for case in ("match","wrong-fingerprint","expired","bad-path"):
            ctx = browser.new_context(service_workers="block")
            try:
                path = "/"+secrets.token_hex(24) if case != "bad-path" else "/"
                url = "http://localhost:49173"+path
                seen=[]; errors=[]
                def route(r):
                    seen.append(r.request.url)
                    if r.request.url == url and r.request.is_navigation_request() and len(seen)==1:
                        r.fulfill(status=200,content_type="text/html",headers=headers,body=bundle["html"])
                    else:
                        r.abort()
                ctx.route("**/*",route)
                page=ctx.new_page(); page.on("pageerror",lambda _: errors.append("page error"))
                page.goto(url); now=int(time.time()*1000)
                packet = dict(version=1,network="stellar:testnet",runId="b"*32,
                    issuedAtMs=now-10000,expiresAtMs=now-1 if case=="expired" else now+40000,
                    payTo=a,cappedAgent=b,aboveCeilingAgent=c)
                text=json.dumps(packet,separators=(",",":"))
                digest=hashlib.sha256(text.encode()).hexdigest()
                page.locator("#bytes").fill(text)
                page.locator("#fingerprint").fill("0"*64 if case=="wrong-fingerprint" else digest)
                page.locator("#mount").click(); page.wait_for_function("document.getElementById('mounted').textContent === 'checked'")
                go=page.get_by_role("button",name="Native setup unavailable",exact=True)
                assert go.is_disabled()
                note=page.locator("#panel output").inner_text()
                assert note.startswith("Native setup locked.") and "No account" in note
                detail=page.locator("#panel pre").first.inner_text()
                if case=="match":
                    assert digest in detail and all(s in detail for s in (a,b,c,"50000000","60000000","17280"))
                    page.get_by_role("button",name="Cancel",exact=True).click()
                    assert page.get_by_role("button",name="Cancel",exact=True).is_disabled() and go.is_disabled()
                    assert page.locator("#panel pre").last.inner_text()==""
                else:
                    assert not detail and page.get_by_role("button",name="Cancel",exact=True).is_disabled()
                assert seen==[url] and not errors
            finally:
                ctx.close()
    finally:
        browser.close()
print("PASS: four offline browser lock cases; no registration, signature, chain access or live proof")
