"""FIFO trace of one victim payment. Pure Python, no packages.
Usage inside the sandbox: python fifo_trace.py <origin_utr> <transactions.json>
transactions.json is a list of {id,time,from,to,amount} sorted by time (ISO strings in the same offset),
built from the get_account_transactions results you collected."""
import json, sys

def trace(origin_id, txs):
    txs = sorted(txs, key=lambda t: (t["time"], t["id"]))
    lots, edges = {}, []
    for t in txs:
        if t["id"] == origin_id:
            lots.setdefault(t["to"], []).append(["ORIGIN", t["amount"]])
            edges.append(t)
            continue
        need, origin_part, parts = t["amount"], 0, []
        q = lots.get(t["from"], [])
        while need > 0 and q:
            used = min(need, q[0][1])
            parts.append((q[0][0], used))
            if q[0][0] == "ORIGIN":
                origin_part += used
            q[0][1] -= used
            need -= used
            if q[0][1] <= 0:
                q.pop(0)
        if need > 0:
            parts.append(("other", need))  # older money we cannot see
        for tag, amt in parts:
            lots.setdefault(t["to"], []).append([tag, amt])
        if origin_part > 0:
            edges.append({**t, "amount": origin_part})
    remaining = {a: round(sum(x[1] for x in q if x[0] == "ORIGIN")) for a, q in lots.items()}
    return edges, {a: v for a, v in remaining.items() if v > 0}

if __name__ == "__main__":
    origin, path = sys.argv[1], sys.argv[2]
    edges, remaining = trace(origin, json.load(open(path)))
    print(json.dumps({"edges": len(edges), "remaining": remaining}, indent=1))
