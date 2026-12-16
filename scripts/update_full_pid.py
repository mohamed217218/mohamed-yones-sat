#!/usr/bin/env python3
"""Build a validated full-PID feed for the three requested orbital positions.

Reads public KingOfSat TV/radio tables as data. Names and cells are never executed.
Output matches the app's KOS2 tuple schema:
  p[pos].t = [[frequency_MHz, vertical_flag, symbol_rate], ...]
  p[pos].c = [[tp_index, sid, vpid, comma_separated_apids, pmt, pcr, name], ...]
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
from html.parser import HTMLParser
import json
import re
import sys
import time
from pathlib import Path
from urllib.request import Request, urlopen

PAGES = {
    "7.0W": {
        "tv": "https://en.kingofsat.net/tv-7W",
        "radio": "https://en.kingofsat.net/radio-7W",
    },
    "7.0E": {
        "tv": "https://en.kingofsat.net/tv-7E",
        "radio": "https://en.kingofsat.net/radio-7E",
    },
    "13.0E": {
        "tv": "https://en.kingofsat.net/tv-13E",
        "radio": "https://en.kingofsat.net/radio-13E",
    },
}
MIN_ACCEPTED = {"7.0W": 400, "7.0E": 20, "13.0E": 800}


class TableParser(HTMLParser):
    """Collect table rows by table class, including nested tables safely."""
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.tables = []
        self.serial = 0

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "table":
            self.serial += 1
            self.stack.append({"serial": self.serial,
                               "classes": set((attrs.get("class") or "").split()),
                               "rows": [], "row": None, "cell": None})
            return
        if not self.stack:
            return
        frame = self.stack[-1]
        if tag == "tr" and frame["row"] is None:
            frame["row"] = []
        elif tag in ("td", "th") and frame["row"] is not None and frame["cell"] is None:
            frame["cell"] = []
        elif tag in ("br", "p", "div") and frame["cell"] is not None:
            frame["cell"].append(" ")

    def handle_endtag(self, tag):
        if not self.stack:
            return
        frame = self.stack[-1]
        if tag in ("td", "th") and frame["cell"] is not None:
            frame["row"].append(re.sub(r"\s+", " ", "".join(frame["cell"])).strip())
            frame["cell"] = None
        elif tag == "tr" and frame["row"] is not None:
            frame["rows"].append(frame["row"])
            frame["row"] = None
        elif tag == "table":
            self.tables.append(frame)
            self.stack.pop()

    def handle_data(self, data):
        if self.stack and self.stack[-1]["cell"] is not None:
            self.stack[-1]["cell"].append(data)


def fetch(url: str) -> str:
    req = Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; ChannelDataUpdater/1.0)"})
    with urlopen(req, timeout=30) as response:
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status} from {url}")
        raw = response.read()
    return raw.decode("utf-8", errors="replace")


def cells_in(html: str):
    parser = TableParser()
    parser.feed(html)
    return sorted(parser.tables, key=lambda x: x["serial"])


def int_first(text: str):
    m = re.search(r"\d+", text or "")
    return int(m.group(0)) if m else None


def int_list(text: str):
    return [int(x) for x in re.findall(r"\d+", text or "")]


def parse_position(text: str):
    m = re.search(r"(\d+(?:\.\d+)?)\s*°\s*([EW])", text or "", re.I)
    if not m:
        return None
    return f"{float(m.group(1)):.1f}{m.group(2).upper()}"


def parse_frequency(text: str):
    m = re.search(r"(\d+(?:\.\d+)?)\s*([HVRL])\b", text or "", re.I)
    if not m:
        return None
    pol = m.group(2).upper()
    if pol not in ("H", "V"):
        return None
    # Receivers in this SDX implementation store integer MHz.
    return int(round(float(m.group(1)))), pol


def load_html(url: str, offline_dir: Path | None, sat: str, kind: str):
    if offline_dir:
        candidates = [offline_dir / f"{sat.replace('.', '').lower()}-{kind}.html",
                      offline_dir / f"kos-{sat.replace('.', '').lower()}-{kind}.html"]
        for p in candidates:
            if p.is_file():
                return p.read_text(encoding="utf-8", errors="replace")
        raise FileNotFoundError(f"No cached page for {sat} {kind} in {offline_dir}")
    return fetch(url)


def parse_satellite(sat: str, urls: dict, offline_dir: Path | None):
    tps = []
    tp_index = {}
    rows = []
    rejects = {}
    duplicate_count = 0
    conflicting = []
    source_rows = 0

    def reject(reason):
        rejects[reason] = rejects.get(reason, 0) + 1

    for kind in ("tv", "radio"):
        html = load_html(urls[kind], offline_dir, sat, kind)
        tables = cells_in(html)
        current_tp = None
        saw_frequency = False
        for table in tables:
            classes = table["classes"]
            if "frequencies-table" in classes:
                if not table["rows"]:
                    current_tp = None
                    continue
                row = table["rows"][0]
                pos = parse_position(row[0] if len(row) > 0 else "")
                freqpol = parse_frequency(row[2] if len(row) > 2 else "")
                sr = int_first(row[7] if len(row) > 7 else "")
                if pos != sat or not freqpol or not sr:
                    current_tp = None
                    continue
                freq, pol = freqpol
                key = (freq, 1 if pol == "V" else 0, sr)
                if key not in tp_index:
                    tp_index[key] = len(tps)
                    tps.append([freq, key[1], sr])
                current_tp = (tp_index[key], freq, pol, sr)
                saw_frequency = True
            elif "kos-channel-table" in classes and "kos-channel-header" not in classes:
                if not current_tp:
                    continue
                for row in table["rows"]:
                    if len(row) < 13:
                        continue
                    if row[1].strip().lower() in ("name", "nom", "nom de la chaîne"):
                        continue
                    source_rows += 1
                    name = row[1].strip()
                    sid = int_first(row[6])
                    vpid = int_first(row[7])
                    apids = int_list(row[8])
                    pmt = int_first(row[9])
                    pcr = int_first(row[10])
                    category = row[3].strip()
                    # Validate the fields required by the service kind. Never infer a PID.
                    if not name or not sid or sid > 65535:
                        reject("bad-name-or-sid")
                        continue
                    if kind == "tv":
                        if not vpid or vpid >= 8191:
                            reject("tv-missing-video-pid")
                            continue
                        radio = False
                    else:
                        if not apids:
                            reject("radio-missing-audio-pid")
                            continue
                        radio = True
                        vpid = 8191
                    if not apids or any(p <= 0 or p >= 8191 for p in apids):
                        reject("missing-or-invalid-audio-pid")
                        continue
                    if not pmt or not pcr or pmt >= 8191 or pcr >= 8191:
                        reject("missing-or-invalid-pmt-pcr")
                        continue
                    if len(apids) > 8:
                        apids = apids[:8]
                    tp_i, freq, pol, sr = current_tp
                    item = {"tp": tp_i, "sid": sid, "vpid": vpid,
                            "apids": apids, "pmt": pmt, "pcr": pcr,
                            "name": name, "radio": radio, "category": category}
                    key = (tp_i, sid)
                    rows.append((key, item))
        if not saw_frequency:
            raise RuntimeError(f"No usable transponders found in {sat} {kind} source")
        if not offline_dir:
            time.sleep(1.5)

    by_key = {}
    name_aliases = []
    for key, item in rows:
        old = by_key.get(key)
        if old is None:
            by_key[key] = item
        elif (old["vpid"], old["apids"], old["pmt"], old["pcr"], old["radio"]) == \
             (item["vpid"], item["apids"], item["pmt"], item["pcr"], item["radio"]):
            if old["name"] != item["name"]:
                name_aliases.append([key[0], key[1], old["name"], item["name"]])
            duplicate_count += 1
        else:
            conflicting.append((key, old, item))
    if conflicting:
        details = []
        for key, left, right in conflicting[:5]:
            details.append({"tp": key[0], "sid": key[1],
                            "left_pids": [left["vpid"], left["apids"], left["pmt"], left["pcr"], left["radio"]],
                            "right_pids": [right["vpid"], right["apids"], right["pmt"], right["pcr"], right["radio"]]})
        raise RuntimeError(f"Conflicting PID data for duplicate services on {sat}: {json.dumps(details)}")

    if len(by_key) < MIN_ACCEPTED[sat]:
        raise RuntimeError(f"Too few complete services for {sat}: {len(by_key)} < {MIN_ACCEPTED[sat]}")

    services = []
    for (tp_i, sid), item in sorted(by_key.items(), key=lambda x: (x[0][0], x[0][1])):
        services.append([tp_i, sid, item["vpid"], ",".join(map(str, item["apids"])),
                         item["pmt"], item["pcr"], item["name"]])

    return {
        "t": tps,
        "c": services,
        "audit": {
            "source_rows": source_rows,
            "accepted_complete_services": len(services),
            "rejected_incomplete": sum(rejects.values()),
            "rejected_by_reason": rejects,
            "exact_duplicates_removed": duplicate_count,
            "same-pid_name_aliases": name_aliases,
        },
    }


def validate_result(result):
    if result.get("v") != 1 or not isinstance(result.get("p"), dict):
        raise RuntimeError("Invalid feed envelope")
    if set(result["p"]) != set(PAGES):
        raise RuntimeError("Feed does not contain exactly the expected positions")
    for sat, obj in result["p"].items():
        if not isinstance(obj.get("t"), list) or not isinstance(obj.get("c"), list):
            raise RuntimeError(f"Invalid table shape for {sat}")
        tp_keys = set()
        for t in obj["t"]:
            if len(t) != 3 or not all(isinstance(x, int) for x in t):
                raise RuntimeError(f"Malformed transponder row for {sat}")
            freq, pol, sr = t
            if not (3000 <= freq <= 13000 and pol in (0, 1) and 1000 <= sr <= 60000):
                raise RuntimeError(f"Invalid transponder values for {sat}")
            key = (freq, pol, sr)
            if key in tp_keys:
                raise RuntimeError(f"Duplicate transponder row for {sat}: {key}")
            tp_keys.add(key)
        seen = set()
        for c in obj["c"]:
            if len(c) != 7:
                raise RuntimeError(f"Malformed service row for {sat}")
            tp_i, sid, vpid, apid_text, pmt, pcr, name = c
            if not isinstance(tp_i, int) or tp_i < 0 or tp_i >= len(obj["t"]):
                raise RuntimeError(f"Invalid transponder reference for {sat}")
            if not isinstance(sid, int) or sid <= 0 or sid > 65535:
                raise RuntimeError(f"Invalid SID for {sat}")
            apids = [int(x) for x in apid_text.split(",") if x]
            is_radio = vpid == 8191
            if not apids or any(x <= 0 or x >= 8191 for x in apids):
                raise RuntimeError(f"Invalid or missing audio PID for {sat}")
            if not is_radio and (not isinstance(vpid, int) or vpid <= 0 or vpid >= 8191):
                raise RuntimeError(f"Invalid or missing video PID for {sat}")
            if any(not isinstance(x, int) or x <= 0 or x >= 8191 for x in (pmt, pcr)):
                raise RuntimeError(f"Invalid or missing PMT/PCR PID for {sat}")
            if not isinstance(name, str) or not name.strip():
                raise RuntimeError(f"Missing name for {sat}")
            key = (tp_i, sid)
            if key in seen:
                raise RuntimeError(f"Duplicate (transponder, SID) in {sat}: {key}")
            seen.add(key)
        if len(obj["c"]) < MIN_ACCEPTED[sat]:
            raise RuntimeError(f"Post-validation count too low for {sat}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", default="data/full-pid.json")
    ap.add_argument("--offline-dir", type=Path,
                    help="Use locally saved HTML pages rather than fetching them")
    args = ap.parse_args()

    positions = {}
    for sat, urls in PAGES.items():
        positions[sat] = parse_satellite(sat, urls, args.offline_dir)
    result = {
        "v": 1,
        "d": datetime.now(timezone.utc).date().isoformat(),
        "source": "KingOfSat",
        "source_note": "Service table facts are sourced from KingOfSat; satellite reception data can change, and a receiver scan remains the final device check.",
        "source_urls": [url for group in PAGES.values() for url in group.values()],
        "pid_contract": "TV requires VPID, one or more APIDs, PMT and PCR; radio requires APID, PMT and PCR. Incomplete records are rejected, never inferred.",
        "p": positions,
    }
    validate_result(result)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    tmp = output.with_suffix(output.suffix + ".tmp")
    tmp.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    tmp.replace(output)
    for sat, obj in positions.items():
        print(f"{sat}: {len(obj['c'])} accepted channels, {len(obj['t'])} transponders; "
              f"{obj['audit']['rejected_incomplete']} incomplete rows rejected; "
              f"{obj['audit']['exact_duplicates_removed']} exact duplicates removed")
    print(f"Wrote {output} ({output.stat().st_size} bytes), date {result['d']}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"update_full_pid failed: {exc}", file=sys.stderr)
        raise
