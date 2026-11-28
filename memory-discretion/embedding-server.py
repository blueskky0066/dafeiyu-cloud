"""Loopback-only Chinese embedding service. No chat text logging or persistent text cache."""
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from fastembed import TextEmbedding

MODEL = "BAAI/bge-small-zh-v1.5"
model = TextEmbedding(model_name=MODEL, cache_dir=os.environ.get("MEMORY_MODEL_CACHE", "/var/cache/dsh-memory-retrieval"), threads=1)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path != "/health":
            self.send_error(404)
            return
        self.respond({"ok": True, "model": MODEL})

    def respond(self, body):
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):
        if self.path != "/embeddings":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 < length <= 131072:
                raise ValueError()
            texts = json.loads(self.rfile.read(length)).get("input")
            if not isinstance(texts, list) or not 0 < len(texts) <= 32 or any(not isinstance(t, str) or len(t) > 2400 for t in texts):
                raise ValueError()
            vectors = list(model.embed(texts, batch_size=32))
            self.respond({"data": [{"embedding": v.tolist()} for v in vectors]})
        except (ValueError, TypeError, json.JSONDecodeError):
            self.send_error(400)
        except Exception:
            self.send_error(503)

HTTPServer(("127.0.0.1", 18379), Handler).serve_forever()
