"""Run the exact locked package in the cloud. No authenticators, credentials or external I/O."""
import hashlib, json, os, re, selectors, subprocess, time
from importlib.metadata import version
from pathlib import Path
from playwright.sync_api import sync_playwright

if not __debug__ or os.name != "posix" or version("playwright") != "1.62.0":
    raise RuntimeError("Unsupported isolated cloud harness")
root = Path(__file__).resolve().parents[3]
bundle = json.loads(subprocess.run(["node",str(root/"apps/demo/test/setup-review-probe.mjs")],
    capture_output=True,check=True,timeout=75).stdout)
assert bundle["release"] == "BLOCKED"
for key in ("html","launch"):
    assert hashlib.sha256(bundle[key].encode()).hexdigest() == bundle[key+"Sha256"]
a,b,c = bundle["addresses"]
fixture = dict(version=1,network="stellar:testnet",runId="c"*32,issuedAtMs=0,expiresAtMs=1,
               payTo=a,cappedAgent=b,aboveCeilingAgent=c)
job = subprocess.Popen(["node","--input-type=module","-"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
try:
    job.stdin.write(bundle["launch"].encode()); job.stdin.close()
    with selectors.DefaultSelector() as sel:
        sel.register(job.stdout,selectors.EVENT_READ)
        assert sel.select(8), "No bounded IPv4 listener announcement"
    url = job.stdout.readline().decode().strip()
    assert re.fullmatch(r"http://localhost:49173/[0-9a-f]{48}",url)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=str(Path(os.environ["KYA_CLOUD_CHROMIUM"]).resolve(strict=True)),
            chromium_sandbox=True,headless=True,args=["--disable-dev-shm-usage","--disable-background-networking"])
        try:
            assert browser.version == "158.0.8127.0"
            ctx=browser.new_context(service_workers="block")
            seen=[]; errors=[]
            def route(r):
                seen.append(r.request.url)
                if r.request.url == url and r.request.is_navigation_request() and len(seen)==1:
                    r.continue_()
                else:
                    r.abort()
            ctx.route("**/*",route)
            page=ctx.new_page(); page.on("pageerror",lambda _:errors.append("page error"))
            response=page.goto(url,wait_until="load",timeout=10000)
            assert response and response.ok
            headers=response.all_headers()
            assert headers["permissions-policy"] == "publickey-credentials-get=(), publickey-credentials-create=()"
            assert headers["content-security-policy"] == (
                "default-src 'none'; script-src 'sha256-"+bundle["script"]+"'; "
                "connect-src https://soroban-testnet.stellar.org https://friendbot.stellar.org; img-src data:; "
                "frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; worker-src 'none'")
            assert headers["cache-control"]=="no-store" and headers["x-frame-options"]=="DENY"
            assert hashlib.sha256(response.body()).hexdigest()==bundle["htmlSha256"]
            assert job.wait(timeout=6)==0 and not job.stdout.read() and not job.stderr.read(), "One-shot server did not terminate cleanly"
            assert page.locator("#panel").inner_text()==""
            proposal=page.locator("#proposal"); fingerprint=page.locator("#fingerprint")
            action=page.get_by_role("button",name="Inspect public proposal")
            now=int(time.time()*1000)
            fixture.update(issuedAtMs=now-1000,expiresAtMs=now+45000)
            packet=json.dumps(fixture,separators=(",",":")).encode()
            digest=hashlib.sha256(packet).hexdigest()
            def choose(data):
                proposal.set_input_files({"name":"proposal.json","mimeType":"application/json","buffer":data})
            choose(b" " * 4097); fingerprint.fill(digest); assert action.is_disabled()
            choose(packet); fingerprint.fill("0"*64)
            page.evaluate("document.getElementById('review').click()")
            assert page.locator("#panel").inner_text() == "", "Synthetic click entered a real handler"
            action.click(); page.wait_for_function("document.getElementById('state').textContent.startsWith('Inspection finished')")
            bad=page.locator("#panel section")
            assert "Native setup locked" in bad.inner_text() and not bad.locator("pre").first.inner_text()
            fingerprint.fill(digest); action.click()
            page.wait_for_function("document.getElementById('state').textContent.startsWith('Inspection finished')")
            checked=page.locator("#panel section")
            detail=checked.locator("pre").first.inner_text()
            assert all(x in detail for x in (a,b,c,digest,"50000000","60000000","17280"))
            assert checked.get_by_role("button",name="Native setup unavailable").is_disabled()
            assert not page.get_by_role("button",name="Download public setup receipt").count()
            checked.get_by_role("button",name="Cancel").click()
            assert checked.get_by_role("button",name="Cancel").is_disabled()
            assert not checked.locator("pre").last.inner_text()
            assert seen==[url] and not errors
        finally:
            browser.close()
finally:
    if job.poll() is None:
        job.terminate()
        try:
            job.wait(timeout=2)
        except subprocess.TimeoutExpired:
            job.kill(); job.wait(timeout=2)
print("PASS: deterministic locked package, pinned notices, one-shot exit and offline browser review")
