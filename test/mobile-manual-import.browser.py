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

def check_horizons(page, submit, now):
    data = snapshot(now, "TEST-HOLD")
    periods = [7, 91, 365, 1095]
    scenarios = []
    for period in periods:
        row = {"fromId": "TEST-HOLD", "toId": "TEST-ALT", "toName": f"Test confronto {period}",
               "horizonDays": period, "amountEUR": 500, "buyValueEUR": 450,
               "switchNetEUR": period, "incrementalEUR": period - 12, "holdNetEUR": 12,
               "quoteAt": now, "decision": "keep"}
        scenarios.append({"horizonDays": period, "scenarios": [row]})
        for kind in ["stock", "etf"]:
            data["rankings"].append({"id": f"TEST-{kind}-{period}", "assetType": kind, "rank": 1,
                                      "horizonDays": period, "netMeanEUR": period, "capitalEUR": 5000})
    data["rankings"].append({"id": "TEST-OTHER-CAPITAL", "assetType": "etf", "horizonDays": 1095,
                             "netMeanEUR": 50000, "capitalEUR": 100000})
    data["reallocation"] = {"byPosition": [{"fromId": "TEST-HOLD", "horizons": scenarios}],
                            "scenarioCoverage": {"asOf": now, "totalPositions": 1}}
    submit(data, "Portafoglio importato.")
    normalize = lambda label: " ".join(label.split())
    for period in periods:
        page.locator('nav [data-tab="reallocate"]').click()
        page.select_option("#funded-horizon", str(period))
        summary = normalize(page.locator("#funded-scenarios details.proposal > summary").text_content())
        assert f"Test confronto {period}" in summary
        money = lambda n: f"{n},00"
        assert f"Guadagno netto atteso con il cambio +{money(period)} €" in summary.replace(".", "")
        assert f"Differenza rispetto a mantenere {'+' if period > 12 else '-'}{money(abs(period - 12))} €" in summary.replace(".", "")
        page.locator('nav [data-tab="rankings"]').click()
        page.select_option("#horizon", str(period))
        rankings = page.locator("#rank-list")
        for kind in ["stock", "etf"]:
            row = rankings.locator(f'[data-asset-type="{kind}"] article')
            assert row.count() == 1
            text = normalize(row.text_content())
            assert f"TEST-{kind}-{period}" in text and "5000,00 €" in text.replace(".", ""), text
        if period == 1095:
            assert "Stima esplorativa a 3 anni" in rankings.text_content()
    legacy = snapshot(now + 100, "TEST-LEGACY")
    legacy["rankings"] = [{"id": "TEST-1096", "assetType": "etf", "horizonDays": 1096,
                            "netMeanEUR": 900, "capitalEUR": 5000}]
    page.locator('nav [data-tab="portfolio"]').click()
    submit(legacy, "Portafoglio importato.")
    page.locator('nav [data-tab="reallocate"]').click()
    page.select_option("#funded-horizon", "1095")
    assert "Nessuna stima verificata a 3 anni" in page.locator("#funded-scenarios").text_content()
    page.locator('nav [data-tab="rankings"]').click()
    page.select_option("#horizon", "1095")
    assert page.locator("#rank-list article").count() == 0
    assert "Nessuna stima verificata a 3 anni" in page.locator("#rank-list").text_content()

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
            check_horizons(page, submit, now + 2000)
            browser.close()
    finally:
        server.shutdown()
        server.server_close()

if __name__ == "__main__":
    check()
    print("Manual file import, rollback, integrity, persistence and horizon-specific rankings and comparisons verified")
