"""Real normal cloud Chromium, inert public packet bytes. No native entrypoint, capability or chain I/O."""
import hashlib, json, os, re, selectors, subprocess, time
from importlib.metadata import version
from pathlib import Path
from playwright.sync_api import sync_playwright

if not __debug__ or os.name != "posix" or version("playwright") != "1.62.0":
    raise RuntimeError("Unsupported isolated cloud harness")
root = Path(__file__).resolve().parents[3]
fixture = json.loads(subprocess.run(["node",str(root/"apps/demo/test/setup-receipt-download-probe.mjs")],
    capture_output=True,check=True,timeout=75).stdout)
a,b,c = fixture["addresses"]
A,B = fixture["contracts"]
name = "kya-setup-" + "e"*32 + ".json"
job = subprocess.Popen(["node","--input-type=module","-"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
try:
    job.stdin.write(fixture["launch"].encode()); job.stdin.close()
    with selectors.DefaultSelector() as sel:
        sel.register(job.stdout,selectors.EVENT_READ)
        assert sel.select(8)
    url = job.stdout.readline().decode().strip()
    assert re.fullmatch(r"http://localhost:49173/[0-9a-f]{48}",url)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=str(Path(os.environ["KYA_CLOUD_CHROMIUM"]).resolve(strict=True)),
            chromium_sandbox=True,headless=True,args=["--disable-dev-shm-usage","--disable-background-networking"])
        try:
            assert browser.version == "158.0.8127.0"
            ctx = browser.new_context(service_workers="block",accept_downloads=True)
            seen=[]; events=[]; errors=[]
            def route(r):
                seen.append(r.request.url)
                if r.request.url==url and r.request.is_navigation_request() and len(seen)==1:
                    r.continue_()
                else:
                    r.abort()
            ctx.route("**/*",route)
            page=ctx.new_page()
            page.on("download",lambda _:events.append("download"))
            page.on("pageerror",lambda _:errors.append("page error"))
            response=page.goto(url,wait_until="load")
            assert response.ok and response.all_headers()["permissions-policy"] == (
                "publickey-credentials-get=(), publickey-credentials-create=()")
            assert job.wait(timeout=6)==0 and not job.stderr.read()
            page.evaluate("""() => {
                const make=URL.createObjectURL.bind(URL), free=URL.revokeObjectURL.bind(URL);
                window.browserUrls={made:[],freed:[]};
                URL.createObjectURL=blob=>{const u=make(blob);window.browserUrls.made.push(u);return u;};
                URL.revokeObjectURL=u=>{
                    window.browserUrls.freed.push(u);
                    free(u);
                    if (window.browserUrls.made.length===1 && window.browserUrls.freed.length===1 &&
                        window.browserUrls.made[0]===u) document.documentElement.dataset.receiptUrlRevoked='yes';
                };
            }""")
            def fill(kind):
                now=int(time.time()*1000)
                run="e"*32
                expiry=now+30000 if kind!="expiring" else now+3500
                proposal=dict(version=1,network="stellar:testnet",runId=run,issuedAtMs=now-1000,expiresAtMs=expiry,
                              payTo=a,cappedAgent=b,aboveCeilingAgent=c)
                raw=json.dumps(proposal,separators=(",",":"))
                digest=hashlib.sha256(raw.encode()).hexdigest()
                receipt=dict(version=1,network="stellar:testnet",runId=run,proposalSha256=digest,
                    capped={"account":A,"deployTx":"1"*64,"adminTx":"2"*64},
                    aboveCeiling={"account":B,"deployTx":"3"*64,"adminTx":"4"*64})
                if kind=="wrong":
                    receipt["proposalSha256"]="0"*64
                if kind=="unknown":
                    receipt["extra"]="unapproved public extension"
                text=json.dumps(receipt,separators=(",",":"))
                page.locator("#proposal").fill(raw)
                page.locator("#digest").fill(digest)
                page.locator("#receipt").fill(text)
                page.locator("#state").evaluate("(node)=>node.textContent=''")
                page.get_by_role("button",name="Inspect bytes").click()
                wanted="Rejected" if kind in ("wrong","unknown") else "Ready"
                page.wait_for_function("p=>document.getElementById('state').textContent===p",arg=wanted)
                return text,expiry
            btn=page.get_by_role("button",name="Download public setup receipt")
            for kind in ("wrong","unknown"):
                fill(kind); assert btn.count()==0
            fill("valid")
            assert "not independent cloud proof" in page.locator("#box").inner_text()
            btn.evaluate("(el)=>el.click()")
            assert events==[] and page.evaluate("browserUrls.made.length")==0
            page.get_by_role("button",name="Cancel fixture").click()
            assert btn.count()==0 and events==[]
            _, expiry=fill("expiring")
            page.wait_for_function("deadline=>Date.now()>=deadline",arg=expiry)
            btn.click()
            assert btn.is_disabled() and events==[] and page.evaluate("browserUrls.made.length")==0
            expected,_=fill("valid")
            with page.expect_download() as sent:
                btn.click()
            download=sent.value
            assert download.suggested_filename==name
            assert Path(download.path()).read_bytes()==expected.encode()
            assert btn.is_disabled() and len(events)==1
            page.locator('html[data-receipt-url-revoked="yes"]').wait_for(state="attached",timeout=6000)
            assert not page.locator("#box a").count()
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
print("PASS: canonical local public receipt, file download and lifetime guards; no native operations")
