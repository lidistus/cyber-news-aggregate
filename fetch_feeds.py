#!/usr/bin/env python3
"""Read feeds.txt, merge new articles into data/YYYY-MM.json. Plain text only."""
import calendar
import hashlib
import html
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import feedparser

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
UA = "Mozilla/5.0 (compatible; feed-archiver/1.0)"
EXCERPT_LEN = 300

# Invisible/bidi characters that could be used to disguise text or URLs.
HIDDEN = r"\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff"
URL_RE = re.compile(r"https?://[^\s<>\"']+")

TAG_RULES = {
    "cve": r"\bCVE-\d{4}-\d{4,}",
    "vulnerability": r"vulnerab|\bflaw|security update|patch(es|ed)?\b",
    "zero-day": r"zero[- ]day|0-day|exploited in the wild|actively exploited",
    "ransomware": r"ransomware|ransom\b|lockbit|extortion",
    "phishing": r"phish|smishing|business email compromise",
    "malware": r"malware|trojan|botnet|infostealer|stealer|backdoor|spyware",
    "breach": r"data breach|breached|data leak|stolen data|exposed data",
    "apt": r"\bapt\d*\b|nation[- ]state|state[- ]sponsored",
    "advisory": r"advisor(y|ies)|\balert\b",
}
RULES = {k: re.compile(v, re.I) for k, v in TAG_RULES.items()}


def clean(text, limit=None):
    """Strip markup and control characters, collapse whitespace, optionally truncate."""
    text = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", text or "")
    text = re.sub(r"(?s)<[^>]*>", " ", text)
    text = html.unescape(text)
    text = re.sub(rf"[\x00-\x1f\x7f{HIDDEN}]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if limit and len(text) > limit:
        text = text[:limit].rsplit(" ", 1)[0] + "…"
    return text


def read_sources():
    sources = []
    for line in (ROOT / "feeds.txt").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        name, _, url = line.partition("|")
        name, url = clean(name).replace(",", ""), url.strip()
        if name and URL_RE.fullmatch(url):
            sources.append((name, url))
        else:
            print(f"Skipping bad line in feeds.txt: {line}", file=sys.stderr)
    return sources


def fetch(name, url):
    feed = feedparser.parse(url, agent=UA)
    if not feed.entries:
        raise RuntimeError(str(feed.get("bozo_exception", "no entries")))
    now = datetime.now(timezone.utc)
    for e in feed.entries:
        link = re.sub(rf"[\s{HIDDEN}]", "", e.get("link") or "")
        if not URL_RE.fullmatch(link):
            continue
        title = clean(e.get("title"), 200) or "(untitled)"
        body = e.get("summary") or ((e.get("content") or [{}])[0].get("value")) or ""
        excerpt = clean(body, EXCERPT_LEN)
        t = e.get("published_parsed") or e.get("updated_parsed")
        when = datetime.fromtimestamp(calendar.timegm(t), timezone.utc) if t else now
        when = min(when, now)
        text = f"{title} {excerpt}"
        yield {
            "id": hashlib.sha1(link.encode()).hexdigest()[:16],
            "title": title,
            "url": link,
            "source": name,
            "date": when.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "excerpt": excerpt,
            "tags": sorted(k for k, rx in RULES.items() if rx.search(text)),
        }


def load_existing():
    items = {}
    for f in DATA.glob("????-??.json"):
        for a in json.loads(f.read_text(encoding="utf-8")):
            items[a["id"]] = a
    return items


def write_if_changed(path, obj):
    text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    if not path.exists() or path.read_text(encoding="utf-8") != text:
        path.write_text(text, encoding="utf-8")


def main():
    DATA.mkdir(exist_ok=True)
    sources = read_sources()
    if not sources:
        sys.exit("feeds.txt has no usable sources")
    items = load_existing()
    new = failed = 0
    for name, url in sources:
        try:
            for a in fetch(name, url):
                if a["id"] not in items:
                    items[a["id"]] = a
                    new += 1
        except Exception as ex:  # keep going if one feed is down
            failed += 1
            print(f"FAILED {name}: {ex}", file=sys.stderr)
    if failed == len(sources):
        sys.exit("all feeds failed")
    print(f"{new} new items")
    if not new:
        return

    months = {}
    for a in items.values():
        months.setdefault(a["date"][:7], []).append(a)
    for month, rows in months.items():
        rows.sort(key=lambda a: a["date"], reverse=True)
        write_if_changed(DATA / f"{month}.json", rows)

    names = sorted({n for n, _ in sources} | {a["source"] for a in items.values()}, key=str.lower)
    write_if_changed(DATA / "index.json", {
        "months": sorted(months, reverse=True),
        "sources": names,
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    })


if __name__ == "__main__":
    main()
