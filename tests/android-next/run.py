"""Run synthetic WebView checks against the isolated adaptiveqa package only."""
import json
import sys
import urllib.request
from pathlib import Path

import websocket


def main():
    name = sys.argv[1] if len(sys.argv) > 1 else "qa"
    if name not in {"qa", "repeat", "signal"}:
        raise SystemExit("Choose qa, repeat, or signal")
    targets = json.load(urllib.request.urlopen("http://127.0.0.1:9223/json/list"))
    if len(targets) != 1:
        raise SystemExit("Forward exactly one isolated QA WebView to port 9223")
    expression = Path(__file__).with_name(name + ".js").read_text(encoding="utf-8")
    with websocket.create_connection(targets[0]["webSocketDebuggerUrl"],
                                     suppress_origin=True, timeout=70) as ws:
        ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {
            "expression": expression, "awaitPromise": True,
            "returnByValue": True, "userGesture": True}}))
        while True:
            message = json.loads(ws.recv())
            if message.get("id") == 1:
                result = message["result"]
                if "exceptionDetails" in result:
                    raise RuntimeError(result["exceptionDetails"])
                values = result["result"]["value"]
                break
    print(json.dumps(values, indent=2))
    if name == "qa":
        ready, chart, blocked = values
        assert ready["ready"] and ready["handled"] and ready["index"] == 1
        assert ready["clockAdvanced"] and not ready["failed"]
        assert chart["prepared"] and chart["streamCalls"] == 0
        assert blocked["metadataCalls"] == blocked["streamCalls"] == 0
    elif name == "repeat":
        assert len(values) == 6
        for row in values[:5]:
            assert row["ready"] and row["handled"] and row["index"] == 1
            assert row["clockAdvanced"] and row["handoff"] == 1
        assert values[5]["index"] == values[5]["handoff"] == 1
    else:
        assert len(values) == 3
        for row in values:
            assert row["ready"] and row["handled"] and row["index"] == 1
            assert row["clockAdvanced"]


if __name__ == "__main__":
    main()
