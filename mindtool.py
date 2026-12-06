#!/usr/bin/env python3
"""Mind-Tool – eine schlanke Notiz- und Ideen-App auf Markdown-Basis.

Alle Notizen sind ganz normale Markdown-Dateien in einem Ordner ("Vault").
Start:  python mindtool.py [--vault PFAD] [--port 5055] [--host 127.0.0.1]
"""
from __future__ import annotations

import argparse
import atexit
import json
import os
import re
import shutil
import socket
import threading
import time
import uuid
import webbrowser
from datetime import datetime
from pathlib import Path

import markdown
from flask import Flask, abort, jsonify, request, send_from_directory

APP_DIR = Path(__file__).resolve().parent
VAULT: Path = APP_DIR / "vault"
META_DIR_NAME = ".mindtool"
TRASH_DIR_NAME = ".trash"
LOCK_STALE_SECONDS = 5 * 60  # ohne Lebenszeichen gilt eine Sperre nach 5 min als verwaist
INSTANCE = {"host": socket.gethostname(), "id": uuid.uuid4().hex}

app = Flask(__name__, static_folder=str(APP_DIR / "static"), static_url_path="/static")

# --------------------------------------------------------------------------- #
# Markdown-Analyse (Tags, Links)
# --------------------------------------------------------------------------- #
CODE_RE = re.compile(r"(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)")
TAG_RE = re.compile(r"(?<![\w#/&])(?<!\]\()#([\w][\w\-/]*)")
WIKILINK_RE = re.compile(r"(!?)\[\[([^\[\]\|]+?)(?:\|([^\[\]]+?))?\]\]")
FRONTMATTER_RE = re.compile(r"\A---\s*\n([\s\S]*?)\n---\s*(?:\n|\Z)")


def split_code(text: str) -> list[tuple[bool, str]]:
    """Zerlegt Text in (ist_code, stück)-Paare, damit Code nicht verändert wird."""
    parts = CODE_RE.split(text)
    return [(i % 2 == 1, p) for i, p in enumerate(parts) if p]


def frontmatter_tags(text: str) -> list[str]:
    m = FRONTMATTER_RE.match(text)
    if not m:
        return []
    tags: list[str] = []
    lines = m.group(1).splitlines()
    for i, line in enumerate(lines):
        mm = re.match(r"^(tags|tag)\s*:\s*(.*)$", line.strip(), re.I)
        if not mm:
            continue
        value = mm.group(2).strip()
        if value:
            value = value.strip("[]")
            tags += [t.strip().strip("'\"").lstrip("#") for t in value.split(",")]
        else:  # YAML-Liste in den Folgezeilen
            for nxt in lines[i + 1:]:
                lm = re.match(r"^\s*-\s*(.+)$", nxt)
                if not lm:
                    break
                tags.append(lm.group(1).strip().strip("'\"").lstrip("#"))
    return [t for t in tags if t]


def extract_tags(text: str) -> list[str]:
    body = FRONTMATTER_RE.sub("", text, count=1)
    found = list(frontmatter_tags(text))
    for is_code, chunk in split_code(body):
        if is_code:
            continue
        for t in TAG_RE.findall(chunk):
            t = t.rstrip("/-")
            if t and not t.replace("_", "").isdigit():
                found.append(t)
    seen, out = set(), []
    for t in found:
        if t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return out


def extract_links(text: str) -> list[str]:
    links = []
    for is_code, chunk in split_code(text):
        if not is_code:
            links += [m.group(2).split("#")[0].strip() for m in WIKILINK_RE.finditer(chunk)]
    return [l for l in links if l]


def note_title(rel: str) -> str:
    return Path(rel).stem


# --------------------------------------------------------------------------- #
# Vault-Index (mit Cache auf Basis der Änderungszeit)
# --------------------------------------------------------------------------- #
_cache: dict[str, dict] = {}
_cache_lock = threading.Lock()


def safe_path(rel: str, must_exist: bool = False) -> Path:
    rel = (rel or "").strip().lstrip("/")
    if not rel:
        abort(400, "Kein Pfad angegeben")
    p = (VAULT / rel).resolve()
    if VAULT.resolve() not in p.parents and p != VAULT.resolve():
        abort(400, "Pfad liegt außerhalb des Vaults")
    if must_exist and not p.exists():
        abort(404, "Nicht gefunden")
    return p


def rel_of(p: Path) -> str:
    return p.resolve().relative_to(VAULT.resolve()).as_posix()


def iter_notes():
    for root, dirs, files in os.walk(VAULT):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        for f in sorted(files):
            if f.lower().endswith(".md") and not f.startswith("."):
                yield Path(root) / f


def read_text(p: Path) -> str:
    return p.read_text(encoding="utf-8", errors="replace")


def index() -> dict[str, dict]:
    """Liefert {rel_pfad: {title, mtime, content, tags, links}} für alle Notizen."""
    result = {}
    with _cache_lock:
        for p in iter_notes():
            rel = rel_of(p)
            try:
                mtime = p.stat().st_mtime
            except FileNotFoundError:
                continue
            entry = _cache.get(rel)
            if not entry or entry["mtime"] != mtime:
                content = read_text(p)
                entry = {
                    "path": rel,
                    "title": note_title(rel),
                    "mtime": mtime,
                    "content": content,
                    "tags": extract_tags(content),
                    "links": extract_links(content),
                }
                _cache[rel] = entry
            result[rel] = entry
        for gone in set(_cache) - set(result):
            _cache.pop(gone, None)
    return result


def resolve_link(target: str, idx: dict[str, dict]) -> str | None:
    """Findet die Notiz zu einem [[Link]] – per Pfad oder per Dateiname."""
    t = target.strip().removesuffix(".md").lower()
    if not t:
        return None
    for rel in idx:
        if rel[:-3].lower() == t:
            return rel
    for rel in idx:
        if note_title(rel).lower() == t.split("/")[-1]:
            return rel
    return None


def backlinks_for(rel: str, idx: dict[str, dict]) -> list[dict]:
    out = []
    for other, e in idx.items():
        if other == rel:
            continue
        if any(resolve_link(l, idx) == rel for l in e["links"]):
            ctx = ""
            for line in e["content"].splitlines():
                if "[[" in line and any(
                    resolve_link(m.group(2).split("#")[0], idx) == rel for m in WIKILINK_RE.finditer(line)
                ):
                    ctx = line.strip()
                    break
            out.append({"path": other, "title": e["title"], "context": ctx[:200]})
    return sorted(out, key=lambda x: x["title"].lower())


# --------------------------------------------------------------------------- #
# Rendering
# --------------------------------------------------------------------------- #
def esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


LIST_ITEM_RE = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")
BLOCK_START_RE = re.compile(r"^\s*(?:[-*+]\s|\d+[.)]\s|>|\|)")


def normalize_blocks(text: str) -> str:
    """Erlaubt Listen, Zitate und Tabellen direkt nach einer Textzeile –
    Python-Markdown braucht dort eine Leerzeile. Die wird hier ergänzt."""
    out, fence, prev = [], False, ""
    lines = [l.expandtabs(4) if LIST_ITEM_RE.match(l) else l for l in text.split("\n")]
    # Listen mit 2er-Einrückung (viele Editoren) auf 4er-Einrückung bringen
    two_space = any(LIST_ITEM_RE.match(l) and (len(l) - len(l.lstrip(" "))) % 4 == 2 for l in lines)
    if two_space:
        lines = [(" " * 2 * (len(l) - len(l.lstrip(" "))) + l.lstrip(" ")) if LIST_ITEM_RE.match(l) else l
                 for l in lines]
    for line in lines:
        if re.match(r"^\s*(```|~~~)", line):
            if not fence and prev.strip():
                out.append("")
            fence = not fence
        elif not fence and BLOCK_START_RE.match(line) and prev.strip():
            same_kind = (LIST_ITEM_RE.match(prev) and LIST_ITEM_RE.match(line)) or \
                        (prev.lstrip().startswith(">") and line.lstrip().startswith(">")) or \
                        (prev.lstrip().startswith("|") and line.lstrip().startswith("|")) or \
                        (prev.startswith((" ", "\t")) and LIST_ITEM_RE.match(line))
            if not same_kind:
                out.append("")
        out.append(line)
        prev = line
    return "\n".join(out)


def render(text: str, idx: dict[str, dict] | None = None) -> str:
    idx = idx if idx is not None else index()
    body = normalize_blocks(FRONTMATTER_RE.sub("", text, count=1))
    out = []
    for is_code, chunk in split_code(body):
        if is_code:
            out.append(chunk)
            continue

        def wl(m):
            embed, target, alias = m.group(1), m.group(2).strip(), m.group(3)
            label = alias.strip() if alias else target
            resolved = resolve_link(target.split("#")[0], idx)
            cls = "wikilink" + ("" if resolved else " missing")
            data = esc(resolved or target.split("#")[0])
            if embed and resolved:
                return f'<a class="{cls} embed" data-target="{data}" href="#">↪ {esc(label)}</a>'
            return f'<a class="{cls}" data-target="{data}" href="#">{esc(label)}</a>'

        chunk = WIKILINK_RE.sub(wl, chunk)
        chunk = TAG_RE.sub(
            lambda m: m.group(0)
            if m.group(1).replace("_", "").isdigit()
            else f'<a class="tag" data-tag="{esc(m.group(1))}" href="#">#{esc(m.group(1))}</a>',
            chunk,
        )
        out.append(chunk)
    html = markdown.markdown(
        "".join(out),
        extensions=["extra", "sane_lists", "nl2br", "toc"],
        output_format="html5",
    )
    # Aufgabenlisten: - [ ] / - [x]
    counter = {"n": 0}

    def task(m):
        checked = m.group(2).lower() == "x"
        n = counter["n"]
        counter["n"] += 1
        return (
            f'{m.group(1)}<input type="checkbox" class="task" data-task="{n}"'
            f'{" checked" if checked else ""}> '
        )

    html = re.sub(r"(<li>(?:<p>)?)\[( |x|X)\]\s", task, html)
    return html


# --------------------------------------------------------------------------- #
# Sperre ("nicht gleichzeitig von mehreren Geräten")
# --------------------------------------------------------------------------- #
def lock_file() -> Path:
    return VAULT / META_DIR_NAME / "lock.json"


def read_lock() -> dict | None:
    try:
        return json.loads(lock_file().read_text(encoding="utf-8"))
    except Exception:
        return None


def write_lock() -> None:
    lock_file().parent.mkdir(parents=True, exist_ok=True)
    old = read_lock()
    data = {
        "host": INSTANCE["host"],
        "id": INSTANCE["id"],
        "pid": os.getpid(),
        "heartbeat": time.time(),
        "since": (old.get("since") if is_mine(old) else None) or time.time(),
    }
    tmp = lock_file().with_suffix(".tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    os.replace(tmp, lock_file())


def is_mine(lock: dict | None) -> bool:
    return bool(lock) and lock.get("id") == INSTANCE["id"]


def lock_status() -> dict:
    lock = read_lock()
    if not lock or is_mine(lock):
        return {"state": "free" if not lock else "mine", "host": INSTANCE["host"]}
    age = time.time() - float(lock.get("heartbeat", 0))
    same_host = lock.get("host") == INSTANCE["host"]
    if age > LOCK_STALE_SECONDS or (same_host and not pid_alive(lock.get("pid"))):
        return {"state": "stale", "other": lock.get("host"), "age": int(age), "host": INSTANCE["host"]}
    return {"state": "foreign", "other": lock.get("host"), "age": int(age), "same_host": same_host,
            "host": INSTANCE["host"]}


def pid_alive(pid) -> bool:
    try:
        os.kill(int(pid), 0)
        return True
    except PermissionError:
        return True
    except (OSError, TypeError, ValueError):
        return False


def release_lock() -> None:
    if is_mine(read_lock()):
        try:
            lock_file().unlink()
        except FileNotFoundError:
            pass


def require_write():
    st = lock_status()
    if st["state"] == "foreign":
        abort(423, f"Der Vault ist gerade auf '{st['other']}' geöffnet. Bitte dort schließen oder übernehmen.")
    if st["state"] != "mine":
        write_lock()


# --------------------------------------------------------------------------- #
# API
# --------------------------------------------------------------------------- #
@app.errorhandler(400)
@app.errorhandler(404)
@app.errorhandler(409)
@app.errorhandler(423)
def err(e):
    return jsonify({"error": getattr(e, "description", str(e))}), e.code


@app.get("/")
def home():
    return send_from_directory(APP_DIR / "static", "index.html")


@app.get("/files/<path:rel>")
def files(rel):
    p = safe_path(rel, must_exist=True)
    return send_from_directory(p.parent, p.name)


@app.get("/api/info")
def info():
    return jsonify({"vault": str(VAULT), "host": INSTANCE["host"]})


@app.get("/api/tree")
def tree():
    idx = index()
    folders = []
    for root, dirs, _ in os.walk(VAULT):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for d in dirs:
            folders.append(rel_of(Path(root) / d))
    notes = [{"path": e["path"], "title": e["title"], "mtime": e["mtime"], "tags": e["tags"]} for e in idx.values()]
    return jsonify({"folders": sorted(folders, key=str.lower), "notes": notes})


@app.get("/api/tags")
def tags():
    counts: dict[str, int] = {}
    names: dict[str, str] = {}
    for e in index().values():
        for t in e["tags"]:
            key = t.lower()
            names.setdefault(key, t)
            counts[key] = counts.get(key, 0) + 1
    return jsonify(sorted(({"tag": names[k], "count": c} for k, c in counts.items()), key=lambda x: x["tag"].lower()))


@app.get("/api/note")
def get_note():
    rel = request.args.get("path", "")
    p = safe_path(rel, must_exist=True)
    idx = index()
    rel = rel_of(p)
    e = idx.get(rel) or {"content": read_text(p), "mtime": p.stat().st_mtime, "tags": []}
    return jsonify({
        "path": rel,
        "title": note_title(rel),
        "content": e["content"],
        "mtime": e["mtime"],
        "tags": e["tags"],
        "backlinks": backlinks_for(rel, idx),
    })


@app.get("/api/mtime")
def get_mtime():
    p = safe_path(request.args.get("path", ""))
    return jsonify({"mtime": p.stat().st_mtime if p.exists() else None})


@app.put("/api/note")
def save_note():
    require_write()
    data = request.get_json(force=True)
    p = safe_path(data.get("path", ""))
    if p.suffix.lower() != ".md":
        abort(400, "Nur .md-Dateien")
    base = data.get("base_mtime")
    if p.exists() and base is not None and not data.get("force"):
        if abs(p.stat().st_mtime - float(base)) > 0.001:
            abort(409, "Die Datei wurde inzwischen außerhalb der App geändert.")
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(f".{p.name}.tmp")
    tmp.write_text(data.get("content", ""), encoding="utf-8")
    os.replace(tmp, p)
    return jsonify({"ok": True, "mtime": p.stat().st_mtime, "tags": extract_tags(data.get("content", ""))})


@app.post("/api/note")
def create_note():
    require_write()
    data = request.get_json(force=True)
    rel = (data.get("path") or "").strip()
    if not rel.lower().endswith(".md"):
        rel += ".md"
    p = safe_path(rel)
    if p.exists():
        if data.get("open_existing"):
            return jsonify({"path": rel_of(p)})
        base, i = p.with_suffix(""), 1
        while p.exists():
            p = Path(f"{base} {i}.md")
            i += 1
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(data.get("content", ""), encoding="utf-8")
    return jsonify({"path": rel_of(p)})


@app.post("/api/folder")
def create_folder():
    require_write()
    p = safe_path(request.get_json(force=True).get("path", ""))
    p.mkdir(parents=True, exist_ok=True)
    return jsonify({"path": rel_of(p)})


@app.post("/api/rename")
def rename():
    """Benennt Notiz oder Ordner um/verschiebt sie und passt [[Links]] an."""
    require_write()
    data = request.get_json(force=True)
    src = safe_path(data.get("old", ""), must_exist=True)
    new_rel = (data.get("new") or "").strip()
    if src.is_file() and not new_rel.lower().endswith(".md"):
        new_rel += ".md"
    dst = safe_path(new_rel)
    if dst.exists():
        abort(409, "Ziel existiert bereits")
    idx_before = index()
    old_rel = rel_of(src)
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(src), str(dst))
    updated = 0
    if dst.is_file():
        new_rel = rel_of(dst)
        new_name = note_title(new_rel)
        for other, e in idx_before.items():
            if other == old_rel:
                other_path = dst
            else:
                other_path = VAULT / other
            if not e["links"]:
                continue

            def repl(m):
                target = m.group(2)
                base, _, heading = target.partition("#")
                if resolve_link(base, idx_before) != old_rel:
                    return m.group(0)
                new_target = new_name + (f"#{heading}" if heading else "")
                alias = f"|{m.group(3)}" if m.group(3) else ""
                return f"{m.group(1)}[[{new_target}{alias}]]"

            text = read_text(other_path)
            new_text = "".join(
                chunk if is_code else WIKILINK_RE.sub(repl, chunk) for is_code, chunk in split_code(text)
            )
            if new_text != text:
                other_path.write_text(new_text, encoding="utf-8")
                updated += 1
    return jsonify({"path": rel_of(dst), "updated_links": updated})


@app.delete("/api/note")
def delete():
    """Verschiebt in den Papierkorb (.trash im Vault), statt endgültig zu löschen."""
    require_write()
    p = safe_path(request.args.get("path", ""), must_exist=True)
    trash = VAULT / TRASH_DIR_NAME
    target = trash / rel_of(p)
    if target.exists():
        target = target.with_name(f"{target.stem} {datetime.now():%Y%m%d-%H%M%S}{target.suffix}")
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(p), str(target))
    return jsonify({"ok": True})


@app.post("/api/render")
def api_render():
    return jsonify({"html": render(request.get_json(force=True).get("content", ""))})


def parse_query(q: str):
    tokens = re.findall(r'"([^"]+)"|(\S+)', q)
    words, tags, paths = [], [], []
    for phrase, word in tokens:
        tok = phrase or word
        if not phrase and tok.startswith("#") and len(tok) > 1:
            tags.append(tok[1:].lower())
        elif not phrase and tok.lower().startswith("tag:"):
            tags.append(tok[4:].lstrip("#").lower())
        elif not phrase and tok.lower().startswith("path:"):
            paths.append(tok[5:].lower())
        else:
            words.append(tok.lower())
    return words, tags, paths


def tag_matches(want: str, have: list[str]) -> bool:
    return any(h.lower() == want or h.lower().startswith(want + "/") for h in have)


@app.get("/api/search")
def search():
    q = request.args.get("q", "").strip()
    if not q:
        return jsonify([])
    words, tags_, paths = parse_query(q)
    results = []
    for e in index().values():
        if not all(tag_matches(t, e["tags"]) for t in tags_):
            continue
        if not all(p in e["path"].lower() for p in paths):
            continue
        hay = e["content"].lower()
        title = e["title"].lower()
        if not all(w in hay or w in title for w in words):
            continue
        score = sum(10 if w in title else 0 for w in words) + sum(hay.count(w) for w in words)
        snippets = []
        if words:
            for line in e["content"].splitlines():
                ll = line.lower()
                if any(w in ll for w in words):
                    snippets.append(line.strip()[:220])
                    if len(snippets) >= 3:
                        break
        results.append({"path": e["path"], "title": e["title"], "score": score, "snippets": snippets,
                        "tags": e["tags"], "mtime": e["mtime"]})
    results.sort(key=lambda r: (-r["score"], -r["mtime"]))
    return jsonify({"results": results, "words": words})


@app.get("/api/lock")
def api_lock():
    return jsonify(lock_status())


@app.post("/api/lock/heartbeat")
def api_heartbeat():
    st = lock_status()
    if st["state"] in ("free", "mine", "stale"):
        write_lock()
        st = lock_status()
    return jsonify(st)


@app.post("/api/lock/takeover")
def api_takeover():
    write_lock()
    return jsonify(lock_status())


@app.post("/api/lock/release")
def api_release():
    release_lock()
    return jsonify({"ok": True})


# --------------------------------------------------------------------------- #
def ensure_welcome():
    VAULT.mkdir(parents=True, exist_ok=True)
    if any(iter_notes()):
        return
    (VAULT / "Willkommen.md").write_text(
        """# Willkommen in Mind-Tool 🧠

Alle Notizen sind normale **Markdown-Dateien** im Vault-Ordner – du kannst sie also auch mit jedem anderen Markdown-Editor öffnen.

## So funktioniert's
- **Hashtags** wie #idee oder verschachtelt #projekt/website verschlagworten eine Notiz.
- **Links** zu anderen Notizen: [[Ideen-Sammlung]] – existiert die Notiz noch nicht, wird sie beim Klick angelegt.
- **Suche** (`Strg/⌘ + Shift + F`): Wörter, "genaue Phrasen", `#tag` und `path:ordner` kombinieren.
- **Schnell öffnen** (`Strg/⌘ + O`), **neue Notiz** (`Strg/⌘ + N`), **Lesen/Bearbeiten umschalten** (`Strg/⌘ + E`).
- Gespeichert wird automatisch.

## Aufgaben
- [x] Mind-Tool starten
- [ ] Erste eigene Idee notieren #todo
""",
        encoding="utf-8",
    )


def main():
    global VAULT
    ap = argparse.ArgumentParser(description="Mind-Tool – Ideen und Notizen in Markdown")
    ap.add_argument("--vault", default=os.environ.get("MINDTOOL_VAULT", str(APP_DIR / "vault")))
    ap.add_argument("--host", default=os.environ.get("MINDTOOL_HOST", "127.0.0.1"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("MINDTOOL_PORT", "5055")))
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()

    VAULT = Path(args.vault).expanduser().resolve()
    ensure_welcome()
    atexit.register(release_lock)

    url = f"http://{'localhost' if args.host in ('127.0.0.1', '0.0.0.0') else args.host}:{args.port}"
    print(f"Mind-Tool läuft: {url}\nVault: {VAULT}\nBeenden mit Strg+C")
    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    app.run(host=args.host, port=args.port, debug=False, threaded=True)


if __name__ == "__main__":
    main()
