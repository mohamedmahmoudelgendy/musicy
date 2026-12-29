"""Measure encoded HTTP response bodies for catalog searches (no audio or artwork)."""
import gzip
import json
from pathlib import Path
import sys
from threading import Lock
import time
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import requests
import catalog_service

original_send = requests.sessions.Session.send
lock = Lock()
responses = []


def measured_send(session, request, **kwargs):
    kwargs["stream"] = True
    response = original_send(session, request, **kwargs)
    encoded = response.raw.read(decode_content=False)
    encoding = response.headers.get("Content-Encoding", "").lower()
    if encoding == "gzip":
        body = gzip.decompress(encoded)
    elif encoding == "deflate":
        body = zlib.decompress(encoded)
    elif not encoding or encoding == "identity":
        body = encoded
    else:
        raise ValueError(f"Unsupported response encoding: {encoding}")
    response._content = body
    response._content_consumed = True
    with lock:
        responses.append((response.status_code, len(encoded), len(body)))
    return response


def main():
    requests.sessions.Session.send = measured_send
    try:
        for query in ["Ramy Sabry", "Sherine", "Ramy Sabry"]:
            with lock:
                responses.clear()
            start = time.monotonic()
            try:
                result = catalog_service.search(query)
                states = result["categoryStates"]
            except Exception as exc:
                states = {"error": str(exc)}
            with lock:
                sample = list(responses)
            print(json.dumps({
                "query": query,
                "responses": len(sample),
                "encodedBodyBytes": sum(row[1] for row in sample),
                "decodedBodyBytes": sum(row[2] for row in sample),
                "states": states,
                "seconds": round(time.monotonic() - start, 2)
            }), flush=True)
    finally:
        requests.sessions.Session.send = original_send


if __name__ == "__main__":
    main()
