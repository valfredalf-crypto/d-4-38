"""Regression for a local PWA checkout. Run with Python Playwright and Chromium."""
import hashlib
import json
import shutil
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

def snapshot(at, name):
    return {"schemaVersion": 1, "id": name, "generatedAt": at,
            "source": {"kind": "trade-republic-session", "collectedAt": at, "portfolioComplete": True},
            "positions": [{"id": name, "name": name, "marketValueEUR": 1}], "cashEUR": 0,
            "rankings": [], "reallocation": {"byPosition": []}}

def bundle(at, current):
    text = "TR Segnali · Revisione del portafoglio\nTest locale di importazione\n"
    raw = text.encode("utf-8")
    return {"schema": 1, "kind": "tr-portfolio-report-bundle-v1",
            "report": {"asOf": at, "slotAt": at-at%1800000, "bytes": len(raw), "text": text,
                       "sha256": hashlib.sha256(raw).hexdigest()}, "snapshot": current, "archivedSnapshot": None}

def check():
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=Path(__file__).resolve().parents[1]/"public"))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
            page = browser.new_page()
            page.goto(f"http://127.0.0.1:{server.server_port}/segnali/mobile/#importa")
            def submit(payload, expected):
                page.locator("#import-file").set_input_files({
                    "name":"test.json", "mimeType":"application/json", "buffer":json.dumps(payload).encode()})
                page.wait_for_function("(s)=>document.querySelector('#import-status').textContent.includes(s)", arg=expected)

            now = int(time.time()*1000)-5000
            latest = snapshot(now, "TEST-CURRENT")
            earlier = snapshot(now-60000,"TEST-ARCHIVE")
            report = bundle(now-1000, earlier)
            submit(latest, "Portafoglio importato.")
            submit(report, "Rapporto importato.")
            page.wait_for_function("document.querySelector('#latest-review').textContent.includes('Test locale')")
            assert "TEST-CURRENT" in page.locator("#positions").text_content()
            old = bundle(now-2000, None)
            submit(old, "È già presente il rapporto")
            assert "TEST-CURRENT" in page.locator("#positions").text_content()
            invalid = bundle(now+1000, None)
            invalid["report"]["sha256"] = "0"*64
            submit(invalid, "Integrità del rapporto non verificata")
            page.reload()
            page.wait_for_function("document.querySelector('#latest-review').textContent.includes('Test locale')")
            assert "TEST-CURRENT" in page.locator("#positions").text_content()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()

if __name__ == "__main__":
    check()
    print("Manual file import, rollback, integrity and persistence verified")
