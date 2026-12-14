#!/usr/bin/env python3
"""Reads feature ids (first column of stdin) and prints the ones active on the cluster at <rpc url>. Read-only."""
import base64
import json
import sys
import urllib.request

url = sys.argv[1]
ids = [line.split()[0] for line in sys.stdin if line.strip()]
active = []
for i in range(0, len(ids), 100):
    chunk = ids[i:i + 100]
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "getMultipleAccounts", "params": [chunk, {"encoding": "base64"}]})
    request = urllib.request.Request(url, body.encode(), {"content-type": "application/json", "user-agent": "sbf-deploy-verify"})
    with urllib.request.urlopen(request, timeout=60) as response:
        accounts = json.load(response)["result"]["value"]
    for feature, account in zip(chunk, accounts):
        # A feature account holds Option<u64>: the activation slot once the feature is active.
        if account and account["owner"] == "Feature111111111111111111111111111111111111" and base64.b64decode(account["data"][0])[:1] == b"\x01":
            active.append(feature)
print(f"{url}: {len(active)} of {len(ids)} known features active", file=sys.stderr)
print("\n".join(active))
