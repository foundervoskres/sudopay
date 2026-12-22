# SudoPay webhook receiver, Python 3.8+, no dependencies.
#   SUDOPAY_WEBHOOK_SECRET=whsec_... python webhook.py
import hashlib
import hmac
import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SECRET = os.environ.get("SUDOPAY_WEBHOOK_SECRET")
if not SECRET:
    raise SystemExit("Set SUDOPAY_WEBHOOK_SECRET: without it anyone could sign an event")
# Test coins are free for anyone: set SUDOPAY_ALLOW_TEST=1 only where you test, never on a live site.
ALLOW_TEST = os.environ.get("SUDOPAY_ALLOW_TEST") == "1"
TOLERANCE_SEC = 300


def verify(secret: str, body: bytes, header: str) -> bool:
    """`body` must be the raw request body: parsing and re-encoding it breaks the signature."""
    parts = dict(p.split("=", 1) for p in (header or "").split(",") if "=" in p)
    t = parts.get("t", "")
    if not t.isdigit() or abs(time.time() - int(t)) > TOLERANCE_SEC:
        return False
    expected = hmac.new(secret.encode(), t.encode() + b"." + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.encode(), parts.get("v1", "").encode())


seen = set()  # in production: a unique column in your database


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length", 0)))
        if not verify(SECRET, body, self.headers.get("SudoPay-Signature", "")):
            self.send_response(400)
            self.end_headers()
            return
        event = json.loads(body)
        if event["id"] not in seen:
            seen.add(event["id"])
            invoice, deposit = event["data"].get("invoice"), event["data"].get("deposit")
            if (invoice or deposit or {}).get("testnet") and not ALLOW_TEST:
                print("test coins, nothing to do:", event["type"], flush=True)
            elif event["type"] == "invoice.paid":
                # Compare the amount with your order's total: the order may have changed since the invoice was made.
                print("ship order", invoice["order_id"], "if it costs", invoice["amount"], flush=True)
            elif event["type"] == "deposit":
                print("add", deposit["credited"], "to", deposit["customer_id"], flush=True)
        self.send_response(200)
        self.end_headers()


if __name__ == "__main__":
    ThreadingHTTPServer(("", int(os.environ.get("PORT", 3000))), Handler).serve_forever()
