# SudoPay webhook receiver, Python 3.8+, no dependencies.
#   SUDOPAY_WEBHOOK_SECRET=whsec_... python webhook.py
import hashlib
import hmac
import json
import os
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

SECRET = os.environ["SUDOPAY_WEBHOOK_SECRET"]  # without it anyone could sign an event
TOLERANCE_SEC = 300


def verify(secret: str, body: bytes, header: str) -> bool:
    """`body` must be the raw request body: parsing and re-encoding it breaks the signature."""
    parts = dict(p.split("=", 1) for p in (header or "").split(",") if "=" in p)
    t = parts.get("t", "")
    if not t.isdigit() or abs(time.time() - int(t)) > TOLERANCE_SEC:
        return False
    expected = hmac.new(secret.encode(), t.encode() + b"." + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts.get("v1", ""))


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
            if event["type"] == "invoice.paid":
                print("ship order", event["data"]["invoice"]["order_id"], flush=True)
            if event["type"] == "deposit":
                d = event["data"]["deposit"]
                print("add", d["credited"], "to", d["customer_id"], flush=True)
        self.send_response(200)
        self.end_headers()


if __name__ == "__main__":
    HTTPServer(("", int(os.environ.get("PORT", 3000))), Handler).serve_forever()
