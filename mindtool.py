#!/usr/bin/env python3
"""Mind-Tool – eine schlanke Notiz- und Ideen-App auf Markdown-Basis.

Alle Notizen sind ganz normale Markdown-Dateien in einem Ordner ("Vault").
Start:  python mindtool.py [--vault PFAD] [--port 5055] [--host 127.0.0.1]
Der Ablageort lässt sich auch in der App unter ⚙ Einstellungen festlegen.
"""
from __future__ import annotations

__version__ = "1.0.0"

import argparse
import atexit
import hashlib
import html as htmllib
import json
import mimetypes
import os
import posixpath
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import uuid
import webbrowser
from datetime import datetime
from pathlib import Path
from urllib.parse import quote, unquote, urlparse
from urllib.request import url2pathname

import markdown
from flask import Flask, abort, jsonify, request, send_from_directory

FROZEN = getattr(sys, "frozen", False)  # als fertige App (Windows/macOS) gestartet
APP_DIR = Path(__file__).resolve().parent
RES_DIR = Path(getattr(sys, "_MEIPASS", APP_DIR))  # Ort der mitgelieferten Dateien (static/)


def default_vault() -> Path:
    """Als App: Ordner „Mind-Tool“ in den Dokumenten, sonst „vault“ neben dem Skript."""
    if not FROZEN:
        return APP_DIR / "vault"
    docs = Path.home() / "Documents"
    if os.name == "nt":  # echter „Dokumente“-Ordner, auch wenn er z. B. nach OneDrive umgeleitet ist
        try:
            import ctypes
            buf = ctypes.create_unicode_buffer(1024)
            if ctypes.windll.shell32.SHGetFolderPathW(None, 5, None, 0, buf) == 0 and buf.value:
                docs = Path(buf.value)
        except Exception:
            pass
    return (docs if docs.is_dir() else Path.home()) / "Mind-Tool"


VAULT: Path = default_vault()
META_DIR_NAME = ".mindtool"
TRASH_DIR_NAME = ".trash"
ATTACH_DIR_NAME = "Anhänge"  # Bilder, Screenshots und hochgeladene Dateien
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif", ".heic"}
LOCK_STALE_SECONDS = 3 * 60  # ohne Lebenszeichen gilt eine Sperre nach 3 min als verwaist
INSTANCE = {"host": socket.gethostname(), "id": uuid.uuid4().hex}

app = Flask(__name__, static_folder=str(RES_DIR / "static"), static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = 100 * 1024 * 1024  # max. 100 MB pro Upload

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


EXTERNAL_RE = re.compile(r"^(?:[a-z][a-z0-9+.\-]*:|#|/)", re.I)
URL_ATTR_RE = re.compile(r'<(img|a)\b([^>]*?)\s(src|href)="([^"]*)"')
MD_LINK_RE = re.compile(r"(!?\[[^\]\n]*\]\()(<[^>\n]+>|[^)\s]+)(\))")


def md_dest(path: str) -> str:
    """Linkziel für Markdown – mit Leerzeichen/Klammern in spitzen Klammern."""
    return f"<{path}>" if re.search(r"[\s()<>]", path) else path


def resolve_file(note_rel: str, url: str) -> str | None:
    """Relativen Link aus einer Notiz auf eine Datei im Vault auflösen.
    Fallbacks, falls die Notiz verschoben wurde: Pfad ab Vault-Wurzel, dann Dateiname in "Anhänge"."""
    path = unquote(url.split("#")[0].split("?")[0])
    if not path:
        return None
    candidates = [posixpath.normpath(posixpath.join(posixpath.dirname(note_rel), path)),
                  posixpath.normpath(path.lstrip("./").replace("../", "")),
                  f"{ATTACH_DIR_NAME}/{posixpath.basename(path)}"]
    for c in candidates:
        if not c.startswith("..") and (VAULT / c).exists():
            return c
    first = candidates[0]
    return None if first.startswith("..") else first


def rewrite_urls(html: str, note_rel: str, idx: dict[str, dict]) -> str:
    """Relative Bild-/Dateilinks auf /files/… umbiegen, .md-Links als Notizlinks behandeln,
    file://-Links als lokale Dateilinks markieren."""
    def fix(m):
        tag, attrs, attr, url = m.groups()
        raw = htmllib.unescape(url)
        head = f"<{tag}{attrs} "
        if raw.lower().startswith("file:"):
            return f'{head}{attr}="{url}" class="filelink" title="{esc(file_url_to_path(raw))}"'
        if EXTERNAL_RE.match(raw):
            return m.group(0)
        target = resolve_file(note_rel, raw)
        if not target:
            return m.group(0)
        if tag == "a" and target.lower().endswith(".md"):
            cls = "wikilink" + ("" if target in idx else " missing")
            return f'{head}href="#" class="{cls}" data-target="{esc(target)}"'
        src = "/files/" + quote(target)
        if tag == "img":
            return f'{head}{attr}="{src}" loading="lazy"'
        return f'{head}{attr}="{src}" class="attachment" data-file="{esc(target)}" target="_blank"'
    return URL_ATTR_RE.sub(fix, html)


def relink(text: str, old_dir: str, new_dir: str, moved_prefix: str | None = None) -> str:
    """Relative Links einer verschobenen Notiz an den neuen Ort anpassen."""
    def fix(m):
        dest = m.group(2)
        angle = dest.startswith("<")
        raw = dest[1:-1] if angle else dest
        if EXTERNAL_RE.match(raw):
            return m.group(0)
        path, sep, frag = raw.partition("#")
        target = posixpath.normpath(posixpath.join(old_dir, unquote(path)))
        if target.startswith("..") or (moved_prefix and (target + "/").startswith(moved_prefix + "/")):
            return m.group(0)
        new = posixpath.relpath(target, new_dir or ".")
        return m.group(1) + md_dest(new + sep + frag) + m.group(3)
    return "".join(c if code else MD_LINK_RE.sub(fix, c) for code, c in split_code(text))


def file_url_to_path(url: str) -> str:
    u = urlparse(url)
    path = url2pathname(u.path) if os.name == "nt" else unquote(u.path)
    if u.netloc and u.netloc.lower() != "localhost":  # Netzwerkpfad file://NAS/freigabe/…
        return ("\\\\" + u.netloc if os.name == "nt" else "//" + u.netloc) + path
    return path


def render(text: str, idx: dict[str, dict] | None = None, note_rel: str = "") -> str:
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
        chunk = re.sub(r"~~(?=\S)(.+?)(?<=\S)~~", r"<del>\1</del>", chunk)  # durchgestrichen
        chunk = TAG_RE.sub(
            lambda m: m.group(0)
            if m.group(1).replace("_", "").isdigit()
            else f'<a class="tag" data-tag="{esc(m.group(1))}" href="#">#{esc(m.group(1))}</a>',
            chunk,
        )
        out.append(chunk)
    html = markdown.markdown(
        "".join(out),
        extensions=["extra", "sane_lists", "nl2br", "toc", "codehilite"],
        extension_configs={"codehilite": {"css_class": "highlight", "guess_lang": False}},
        output_format="html5",
    )
    html = rewrite_urls(html, note_rel, idx)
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
# Sperren pro Notiz
#   Lesen ist immer und für alle gleichzeitig möglich. Wer eine Notiz
#   bearbeitet, sperrt nur diese eine Datei. Die Sperrdateien liegen in
#   <vault>/.mindtool/locks/, damit sie auf jedem Rechner sichtbar sind, der
#   denselben Ordner nutzt (Netzwerkfreigabe, Synology Drive, …).
# --------------------------------------------------------------------------- #
_granted: dict[str, str] = {}  # rel_pfad -> client_id (von diesem Prozess vergebene Sperren)


def locks_dir() -> Path:
    return VAULT / META_DIR_NAME / "locks"


def lock_path(rel: str) -> Path:
    return locks_dir() / (hashlib.sha1(rel.lower().encode("utf-8")).hexdigest() + ".json")


def pid_alive(pid) -> bool:
    try:
        os.kill(int(pid), 0)
        return True
    except PermissionError:
        return True
    except (OSError, TypeError, ValueError):
        return False


def _raw_lock(rel: str) -> dict | None:
    try:
        return json.loads(lock_path(rel).read_text(encoding="utf-8"))
    except Exception:
        return None


def is_stale(d: dict) -> bool:
    if time.time() - float(d.get("heartbeat", 0)) > LOCK_STALE_SECONDS:
        return True
    # Server auf diesem Rechner ist abgestürzt/beendet → Sperre verwaist
    return d.get("host") == INSTANCE["host"] and d.get("server") != INSTANCE["id"] and not pid_alive(d.get("pid"))


def active_lock(rel: str) -> dict | None:
    d = _raw_lock(rel)
    return None if not d or is_stale(d) else d


def client_id() -> str:
    cid = request.headers.get("X-Client", "")
    if not cid:  # sendBeacon kann keine Header setzen
        cid = (request.get_json(silent=True, force=True) or {}).get("client", "")
    return str(cid)[:64]


def client_user() -> str:
    name = unquote(request.headers.get("X-User", "")).strip()[:60]
    return name or INSTANCE["host"]


def lock_info(d: dict | None) -> dict | None:
    if not d:
        return None
    return {"user": d.get("user"), "host": d.get("host"), "since": d.get("since"),
            "age": int(time.time() - float(d.get("heartbeat", 0)))}


def foreign_lock(rel: str) -> dict | None:
    d = active_lock(rel)
    return d if d and d.get("client") != client_id() else None


def acquire_lock(rel: str, force: bool = False) -> tuple[bool, dict | None]:
    cid = client_id()
    if not cid:
        abort(400, "Client-Kennung fehlt")
    cur = active_lock(rel)
    if cur and cur.get("client") != cid and not force:
        return False, cur
    data = {
        "path": rel, "client": cid, "user": client_user(), "host": INSTANCE["host"],
        "server": INSTANCE["id"], "pid": os.getpid(), "heartbeat": time.time(),
        "since": cur.get("since") if cur and cur.get("client") == cid else time.time(),
    }
    p = lock_path(rel)
    p.parent.mkdir(parents=True, exist_ok=True)
    if not p.exists():
        try:  # atomar anlegen – gewinnt bei gleichzeitigem Zugriff nur einer
            fd = os.open(p, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f)
        except FileExistsError:
            other = active_lock(rel)
            if other and other.get("client") != cid and not force:
                return False, other
            _write_lock(p, data)
    else:
        _write_lock(p, data)
    check = active_lock(rel)
    if not check or check.get("client") != cid:
        return False, check
    _granted[rel] = cid
    return True, check


def _write_lock(p: Path, data: dict) -> None:
    tmp = p.with_name(f"{p.name}.{uuid.uuid4().hex[:8]}.tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    os.replace(tmp, p)


def release_lock(rel: str, cid: str | None = None) -> None:
    cid = cid or client_id()
    d = _raw_lock(rel)
    if d and d.get("client") == cid:
        try:
            lock_path(rel).unlink()
        except FileNotFoundError:
            pass
    _granted.pop(rel, None)


def release_all_granted() -> None:
    """Beim Beenden oder Wechsel des Vaults alle von hier vergebenen Sperren lösen."""
    for rel, cid in list(_granted.items()):
        d = _raw_lock(rel)
        if d and d.get("client") == cid and d.get("server") == INSTANCE["id"]:
            try:
                lock_path(rel).unlink()
            except FileNotFoundError:
                pass
    _granted.clear()


def all_locks() -> dict[str, dict]:
    out = {}
    try:
        files = list(locks_dir().glob("*.json"))
    except OSError:
        return out
    for f in files:
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            continue
        if d.get("path") and not is_stale(d):
            out[d["path"]] = d
    return out


def require_unlocked(rel: str) -> None:
    d = foreign_lock(rel)
    if d:
        abort(423, f"„{note_title(rel)}“ wird gerade von {d.get('user')} ({d.get('host')}) bearbeitet.")


def require_unlocked_tree(folder_rel: str) -> None:
    prefix = folder_rel.rstrip("/") + "/"
    for rel, d in all_locks().items():
        if rel.startswith(prefix) and d.get("client") != client_id():
            abort(423, f"„{note_title(rel)}“ im Ordner wird gerade von {d.get('user')} bearbeitet.")


def require_vault() -> None:
    if not VAULT.is_dir():
        abort(503, f"Der Ablageort ist nicht erreichbar: {VAULT}")


# --------------------------------------------------------------------------- #
# Einstellungen (pro Rechner, nicht im Vault)
# --------------------------------------------------------------------------- #
CONFIG_FILE = Path.home() / ".mindtool" / "config.json"
VAULT_SOURCE = "Standard"


def load_config() -> dict:
    try:
        return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_config(cfg: dict) -> None:
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")


def is_local_request() -> bool:
    return request.remote_addr in ("127.0.0.1", "::1", "::ffff:127.0.0.1")


def require_local() -> None:
    if not is_local_request():
        abort(403, "Die Einstellungen können nur direkt auf dem Rechner geändert werden, auf dem der Server läuft.")


def count_notes(p: Path, limit: int = 1000, max_depth: int = 99) -> int:
    n = 0
    base_depth = len(p.parts)
    try:
        for root, dirs, files in os.walk(p):
            depth = len(Path(root).parts) - base_depth
            dirs[:] = [d for d in dirs if not d.startswith(".")] if depth < max_depth else []
            n += sum(1 for f in files if f.lower().endswith(".md"))
            if n >= limit:
                break
    except OSError:
        pass
    return n


def roots() -> list[dict]:
    out = [{"label": "Benutzerordner", "path": str(Path.home())}]
    if os.name == "nt":
        import string
        out += [{"label": f"Laufwerk {d}:", "path": f"{d}:\\"} for d in string.ascii_uppercase if Path(f"{d}:\\").exists()]
    else:
        vol = Path("/Volumes")
        if vol.is_dir():  # macOS: eingebundene Netzlaufwerke
            out += [{"label": v.name, "path": str(v)} for v in sorted(vol.iterdir()) if v.is_dir()]
        for extra in ("/mnt", "/media"):
            if Path(extra).is_dir():
                out.append({"label": extra, "path": extra})
    syno = Path.home() / "SynologyDrive"
    if syno.is_dir():
        out.insert(1, {"label": "SynologyDrive", "path": str(syno)})
    return out


def switch_vault(p: Path) -> None:
    global VAULT
    release_all_granted()
    VAULT = p
    with _cache_lock:
        _cache.clear()


# --------------------------------------------------------------------------- #
# API
# --------------------------------------------------------------------------- #
@app.errorhandler(400)
@app.errorhandler(403)
@app.errorhandler(404)
@app.errorhandler(409)
@app.errorhandler(413)
@app.errorhandler(423)
@app.errorhandler(503)
def err(e):
    return jsonify({"error": getattr(e, "description", str(e))}), e.code


@app.get("/")
def home():
    return send_from_directory(RES_DIR / "static", "index.html")


@app.get("/files/<path:rel>")
def files(rel):
    p = safe_path(rel, must_exist=True)
    return send_from_directory(p.parent, p.name)


@app.get("/api/info")
def info():
    return jsonify({"vault": str(VAULT), "vault_ok": VAULT.is_dir(), "host": INSTANCE["host"],
                    "local": is_local_request()})


@app.get("/api/tree")
def tree():
    require_vault()
    idx = index()
    folders = []
    for root, dirs, _ in os.walk(VAULT):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for d in dirs:
            rel = rel_of(Path(root) / d)
            if (rel + "/").startswith(ATTACH_DIR_NAME + "/") and not any(
                    k.startswith(rel + "/") for k in idx):
                continue  # Ordner nur mit Bildern/Anhängen nicht im Notizbaum zeigen
            folders.append(rel)
    cid = client_id()
    locks = {rel: {**lock_info(d), "mine": d.get("client") == cid} for rel, d in all_locks().items()}
    notes = [{"path": e["path"], "title": e["title"], "mtime": e["mtime"], "tags": e["tags"],
              "lock": locks.get(e["path"])} for e in idx.values()]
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
    require_vault()
    p = safe_path(request.args.get("path", ""), must_exist=True)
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
        "lock": lock_info(foreign_lock(rel)),
    })


@app.get("/api/status")
def note_status():
    """Änderungszeit + Sperrstatus einer Notiz (wird regelmäßig abgefragt)."""
    p = safe_path(request.args.get("path", ""))
    rel = rel_of(p)
    d = active_lock(rel)
    return jsonify({
        "mtime": p.stat().st_mtime if p.exists() else None,
        "lock": lock_info(d) if d and d.get("client") != client_id() else None,
        "mine": bool(d and d.get("client") == client_id()),
    })


@app.put("/api/note")
def save_note():
    require_vault()
    data = request.get_json(force=True)
    p = safe_path(data.get("path", ""))
    if p.suffix.lower() != ".md":
        abort(400, "Nur .md-Dateien")
    require_unlocked(rel_of(p))
    base = data.get("base_mtime")
    if p.exists() and base is not None and not data.get("force"):
        if abs(p.stat().st_mtime - float(base)) > 0.001:
            abort(409, "Die Datei wurde inzwischen außerhalb der App geändert.")
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(f".{p.name}.{uuid.uuid4().hex[:6]}.tmp")
    tmp.write_text(data.get("content", ""), encoding="utf-8")
    os.replace(tmp, p)
    return jsonify({"ok": True, "mtime": p.stat().st_mtime, "tags": extract_tags(data.get("content", ""))})


@app.post("/api/note")
def create_note():
    require_vault()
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
    try:  # nicht überschreiben, falls jemand anderes die Datei gerade angelegt hat
        with open(p, "x", encoding="utf-8") as f:
            f.write(data.get("content", ""))
    except FileExistsError:
        pass
    return jsonify({"path": rel_of(p)})


@app.post("/api/folder")
def create_folder():
    require_vault()
    p = safe_path(request.get_json(force=True).get("path", ""))
    p.mkdir(parents=True, exist_ok=True)
    return jsonify({"path": rel_of(p)})


@app.post("/api/rename")
def rename():
    """Benennt Notiz oder Ordner um/verschiebt sie und passt [[Links]] an."""
    require_vault()
    data = request.get_json(force=True)
    src = safe_path(data.get("old", ""), must_exist=True)
    old_rel = rel_of(src)
    if src.is_dir():
        require_unlocked_tree(old_rel)
    else:
        require_unlocked(old_rel)
    new_rel = (data.get("new") or "").strip()
    if src.is_file() and not new_rel.lower().endswith(".md"):
        new_rel += ".md"
    dst = safe_path(new_rel)
    if dst.exists():
        abort(409, "Ziel existiert bereits")
    idx_before = index()
    had_lock = src.is_file() and bool(active_lock(old_rel))
    dst.parent.mkdir(parents=True, exist_ok=True)
    moved_notes = []
    if src.is_dir():
        moved_notes = [rel for rel in idx_before if rel.startswith(old_rel + "/")]
    shutil.move(str(src), str(dst))
    new_base = rel_of(dst)
    if src.suffix.lower() == ".md" or moved_notes:
        pairs = [(old_rel, new_base)] if not moved_notes else \
                [(r, new_base + r[len(old_rel):]) for r in moved_notes]
        for o, n in pairs:
            if posixpath.dirname(o) == posixpath.dirname(n):
                continue
            np_ = VAULT / n
            text = read_text(np_)
            fixed = relink(text, posixpath.dirname(o), posixpath.dirname(n), old_rel if moved_notes else None)
            if fixed != text:
                np_.write_text(fixed, encoding="utf-8")
    updated, skipped = 0, 0
    if dst.is_file():
        new_rel = rel_of(dst)
        if had_lock:  # eigene Sperre zieht mit um
            release_lock(old_rel)
            acquire_lock(new_rel)
        new_name = note_title(new_rel)
        for other, e in idx_before.items():
            if not e["links"]:
                continue
            other_path = dst if other == old_rel else VAULT / other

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
                if foreign_lock(rel_of(other_path)):
                    skipped += 1  # wird gerade von jemand anderem bearbeitet
                    continue
                other_path.write_text(new_text, encoding="utf-8")
                updated += 1
    return jsonify({"path": rel_of(dst), "updated_links": updated, "skipped_links": skipped})


@app.delete("/api/note")
def delete():
    """Verschiebt in den Papierkorb (.trash im Vault), statt endgültig zu löschen."""
    require_vault()
    p = safe_path(request.args.get("path", ""), must_exist=True)
    rel = rel_of(p)
    if p.is_dir():
        require_unlocked_tree(rel)
    else:
        require_unlocked(rel)
    trash = VAULT / TRASH_DIR_NAME
    target = trash / rel
    if target.exists():
        target = target.with_name(f"{target.stem} {datetime.now():%Y%m%d-%H%M%S}{target.suffix}")
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(p), str(target))
    if p.suffix.lower() == ".md":
        release_lock(rel)
    return jsonify({"ok": True})


@app.post("/api/lock")
def api_lock():
    """Notiz zum Bearbeiten sperren. force=True übernimmt eine fremde Sperre."""
    data = request.get_json(force=True)
    p = safe_path(data.get("path", ""), must_exist=True)
    ok, d = acquire_lock(rel_of(p), bool(data.get("force")))
    return jsonify({"ok": ok, "lock": None if ok else lock_info(d)})


@app.post("/api/lock/heartbeat")
def api_heartbeat():
    """Hält die eigene Sperre am Leben. ok=False → Sperre wurde übernommen."""
    rel = rel_of(safe_path(request.get_json(force=True).get("path", "")))
    d = _raw_lock(rel)
    if d and d.get("client") == client_id():
        d["heartbeat"] = time.time()
        _write_lock(lock_path(rel), d)
        _granted[rel] = d["client"]
        return jsonify({"ok": True})
    if not active_lock(rel):  # Sperre war verwaist/weg → neu holen
        ok, d = acquire_lock(rel)
        return jsonify({"ok": ok, "lock": None if ok else lock_info(d)})
    return jsonify({"ok": False, "lock": lock_info(active_lock(rel))})


@app.post("/api/lock/release")
def api_release():
    data = request.get_json(silent=True, force=True) or {}
    if data.get("path"):
        release_lock(rel_of(safe_path(data["path"])), client_id())
    return jsonify({"ok": True})


@app.post("/api/render")
def api_render():
    data = request.get_json(force=True)
    note = data.get("path", "")
    return jsonify({"html": render(data.get("content", ""), note_rel=rel_of(safe_path(note)) if note else "")})


# ------------------------------------------------ Anhänge, Dateien, Code-Farben
def clean_filename(name: str) -> str:
    name = Path((name or "").replace("\\", "/")).name
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "-", name).strip(" .")
    return name[:120] or "datei"


def link_from(note_rel: str, target_rel: str) -> str:
    note_dir = posixpath.dirname(note_rel) if note_rel else ""
    return posixpath.relpath(target_rel, note_dir or ".")


def md_for(note_rel: str, target_rel: str) -> tuple[str, bool]:
    link = md_dest(link_from(note_rel, target_rel))
    name = posixpath.basename(target_rel)
    if Path(name).suffix.lower() in IMAGE_EXT:
        return f"![{Path(name).stem}]({link})", True
    if name.lower().endswith(".md"):
        return f"[{Path(name).stem}]({link})", False
    return f"[{name}]({link})", False


@app.post("/api/upload")
def upload():
    """Bild/Screenshot/Datei in den Ordner "Anhänge" des Ablageorts kopieren."""
    require_vault()
    f = request.files.get("file")
    if not f:
        abort(400, "Keine Datei übertragen")
    name = clean_filename(f.filename or "")
    ext = Path(name).suffix.lower() or mimetypes.guess_extension(f.mimetype or "") or ".bin"
    if request.form.get("screenshot") or name.lower() in ("image.png", "blob", "datei", "pasted graphic.png"):
        name = f"Screenshot {datetime.now():%Y-%m-%d %H-%M-%S}{'.jpg' if ext == '.jpe' else ext}"
    folder = VAULT / ATTACH_DIR_NAME
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / name
    i = 1
    while target.exists():
        target = folder / f"{Path(name).stem} {i}{Path(name).suffix}"
        i += 1
    f.save(target)
    note = request.form.get("note", "")
    note_rel = rel_of(safe_path(note)) if note else ""
    md, is_img = md_for(note_rel, rel_of(target))
    return jsonify({"path": rel_of(target), "markdown": md, "image": is_img})


@app.get("/api/files")
def list_files():
    """Alle Dateien im Ablageort (für "Datei verlinken")."""
    require_vault()
    note = request.args.get("note", "")
    note_rel = rel_of(safe_path(note)) if note else ""
    out = []
    for root, dirs, fs in os.walk(VAULT):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        for fn in sorted(fs, key=str.lower):
            if fn.startswith(".") or fn.endswith(".tmp"):
                continue
            fp = Path(root) / fn
            rel = rel_of(fp)
            if rel == note_rel:
                continue
            md, is_img = md_for(note_rel, rel)
            try:
                size = fp.stat().st_size
            except OSError:
                size = 0
            out.append({"path": rel, "size": size, "image": is_img, "note": fn.lower().endswith(".md"), "markdown": md})
            if len(out) >= 3000:
                return jsonify(out)
    return jsonify(out)


OPEN_EXT = {".pdf", ".txt", ".md", ".csv", ".rtf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt",
            ".ods", ".odp", ".pages", ".numbers", ".key", ".vsdx", ".mpp", ".zip", ".mp3", ".mp4", ".mov", ".wav",
            ".m4a", ".html", ".htm", ".json", ".xml", ".log", ".eml", ".msg"} | IMAGE_EXT


@app.post("/api/open")
def open_file():
    """Verlinkte Datei mit dem passenden Programm öffnen (nur am Server-Rechner).
    Unbekannte Dateitypen (z. B. Programme, Skripte) werden nur im Finder/Explorer gezeigt."""
    require_local()
    data = request.get_json(force=True)
    if data.get("vault_path"):
        fp = safe_path(data["vault_path"], must_exist=True)
    else:
        raw = (data.get("path") or "").strip()
        fp = Path(file_url_to_path(raw) if raw.lower().startswith("file:") else raw).expanduser()
    if not fp.exists():
        abort(404, f"Datei nicht gefunden: {fp}")
    reveal = fp.suffix.lower() not in OPEN_EXT and not (fp.is_dir() and fp.suffix.lower() != ".app")
    try:
        if sys.platform == "darwin":
            subprocess.Popen(["open", "-R", str(fp)] if reveal else ["open", str(fp)])
        elif os.name == "nt":
            if reveal:
                subprocess.Popen(["explorer", "/select,", str(fp)])
            else:
                os.startfile(str(fp))  # noqa
        else:
            subprocess.Popen(["xdg-open", str(fp.parent if reveal else fp)])
    except OSError as e:
        abort(400, f"Konnte nicht geöffnet werden: {e}")
    return jsonify({"ok": True, "revealed": reveal, "path": str(fp)})


@app.get("/highlight.css")
def highlight_css():
    """Farben für Codeblöcke (hell/dunkel) – erzeugt von Pygments, falls installiert."""
    try:
        from pygments.formatters import HtmlFormatter
        css = (HtmlFormatter(style="github-dark").get_style_defs(":root:not(.light) .highlight") + "\n" +
               HtmlFormatter(style="default").get_style_defs(":root.light .highlight"))
    except Exception:
        css = "/* Pygments nicht installiert – Code ohne Farben */"
    return app.response_class(css, mimetype="text/css")


# ------------------------------- Einstellungen ----------------------------- #
@app.get("/api/admin")
def admin_get():
    cfg = load_config()
    return jsonify({
        "vault": str(VAULT), "vault_ok": VAULT.is_dir(), "source": VAULT_SOURCE,
        "default": str(default_vault()), "config_file": str(CONFIG_FILE),
        "recent": [r for r in cfg.get("recent", []) if r != str(VAULT)],
        "local": is_local_request(), "host": INSTANCE["host"], "notes": count_notes(VAULT),
    })


@app.get("/api/admin/browse")
def admin_browse():
    require_local()
    raw = request.args.get("path") or str(VAULT if VAULT.is_dir() else Path.home())
    p = Path(raw).expanduser()
    if not p.is_dir():
        abort(404, f"Ordner nicht gefunden: {p}")
    try:
        dirs = sorted(({"name": d.name, "path": str(d)} for d in p.iterdir()
                       if d.is_dir() and not d.name.startswith(".")), key=lambda x: x["name"].lower())
    except PermissionError:
        abort(403, "Keine Berechtigung für diesen Ordner")
    parent = str(p.parent) if p.parent != p else None
    return jsonify({"path": str(p.resolve()), "parent": parent, "dirs": dirs, "roots": roots(),
                    "notes": count_notes(p, 200, max_depth=2)})


@app.post("/api/admin/vault")
def admin_set_vault():
    global VAULT_SOURCE
    require_local()
    data = request.get_json(force=True)
    raw = (data.get("path") or "").strip()
    if not raw:
        abort(400, "Bitte einen Pfad angeben")
    p = Path(raw).expanduser()
    if not p.is_absolute():
        abort(400, "Bitte einen vollständigen Pfad angeben (z. B. /Volumes/Team/Notizen oder \\\\NAS\\Team\\Notizen)")
    created = False
    if not p.exists():
        if not data.get("create"):
            abort(404, f"Den Ordner gibt es nicht: {p}")
        try:
            p.mkdir(parents=True)
            created = True
        except OSError as e:
            abort(400, f"Ordner konnte nicht angelegt werden: {e}")
    if not p.is_dir():
        abort(400, "Das ist kein Ordner")
    try:  # Schreibrechte prüfen
        probe = p / f".mindtool-probe-{uuid.uuid4().hex[:6]}"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
    except OSError as e:
        abort(403, f"Keine Schreibrechte in diesem Ordner: {e}")
    p = p.resolve()
    switch_vault(p)
    if created:
        ensure_welcome()
    cfg = load_config()
    cfg["vault"] = str(p)
    cfg["recent"] = [str(p)] + [r for r in cfg.get("recent", []) if r != str(p)][:7]
    save_config(cfg)
    warn = None
    if VAULT_SOURCE in ("Startparameter", "Umgebungsvariable"):
        warn = (f"Hinweis: Mind-Tool wurde mit einem festen Ablageort ({VAULT_SOURCE}) gestartet. "
                "Beim nächsten Start gilt wieder dieser – entferne ihn, damit die Einstellung dauerhaft wirkt.")
    else:
        VAULT_SOURCE = "Einstellungen"
    return jsonify({"ok": True, "vault": str(p), "warning": warn})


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
    global VAULT, VAULT_SOURCE
    ap = argparse.ArgumentParser(description="Mind-Tool – Ideen und Notizen in Markdown")
    ap.add_argument("--vault", help="Ablageort der Notizen (überschreibt die Einstellungen)")
    ap.add_argument("--host", default=os.environ.get("MINDTOOL_HOST", "127.0.0.1"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("MINDTOOL_PORT", "5055")))
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--window", action=argparse.BooleanOptionalAction, default=FROZEN,
                    help="in einem eigenen App-Fenster statt im Browser öffnen (Standard bei der fertigen App)")
    # macOS übergibt beim Start aus dem Finder teils "-psn_…" – ignorieren
    args, _ = ap.parse_known_args()

    # Reihenfolge: Startparameter > Umgebungsvariable > Einstellungen > Standard
    cfg = load_config()
    if args.vault:
        raw, VAULT_SOURCE = args.vault, "Startparameter"
    elif os.environ.get("MINDTOOL_VAULT"):
        raw, VAULT_SOURCE = os.environ["MINDTOOL_VAULT"], "Umgebungsvariable"
    elif cfg.get("vault"):
        raw, VAULT_SOURCE = cfg["vault"], "Einstellungen"
    else:
        raw, VAULT_SOURCE = str(default_vault()), "Standard"
    VAULT = Path(raw).expanduser().absolute()

    if VAULT_SOURCE == "Standard":
        ensure_welcome()
    elif not VAULT.is_dir():
        print(f"⚠ Ablageort nicht erreichbar: {VAULT}\n  (Netzlaufwerk verbunden?) – in der App unter ⚙ Einstellungen änderbar.")
    atexit.register(release_all_granted)

    if args.window:
        return run_window(args.host, args.port)

    url = f"http://{'localhost' if args.host in ('127.0.0.1', '0.0.0.0') else args.host}:{args.port}"
    print(f"Mind-Tool läuft: {url}\nVault: {VAULT}  ({VAULT_SOURCE})\nBeenden mit Strg+C")
    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    app.run(host=args.host, port=args.port, debug=False, threaded=True)


def run_window(host: str, port: int) -> None:
    """Startet den Server im Hintergrund und zeigt die Oberfläche in einem App-Fenster.

    Ist der gewünschte Port belegt, wird der nächste freie genommen. Schließen des
    Fensters beendet die App und gibt eigene Sperren frei. Fehlt die Fensterkomponente,
    öffnet sich stattdessen der Browser.
    """
    import logging
    from werkzeug.serving import make_server

    logging.getLogger("werkzeug").setLevel(logging.WARNING)  # kein Protokoll jeder Anfrage
    server = None
    for p in range(port, port + 20):
        try:
            server = make_server(host, p, app, threaded=True)
            break
        except OSError:
            continue
    if server is None:
        server = make_server(host, 0, app, threaded=True)
    url = f"http://{'localhost' if host in ('127.0.0.1', '0.0.0.0') else host}:{server.server_port}/"
    threading.Thread(target=server.serve_forever, daemon=True).start()

    try:
        import webview
    except ImportError:
        webbrowser.open(url)
        try:
            threading.Event().wait()
        except KeyboardInterrupt:
            pass
        return
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
    class Bridge:
        """Die Seite meldet hierüber, ob ungespeicherte Änderungen vorliegen."""
        dirty = False

        def set_dirty(self, flag):
            Bridge.dirty = bool(flag)

    win = webview.create_window("Mind-Tool", url, width=1280, height=820, min_size=(720, 480),
                                text_select=True, zoomable=True, js_api=Bridge())
    closing = {"ready": False}

    def on_closing():
        """Vor dem Schließen ungespeicherte Änderungen sichern und Sperren freigeben.

        Nur wenn noch etwas ungespeichert ist, wird der erste Versuch abgebrochen: die Seite
        speichert, danach schließt sich das Fenster (gilt auch für „Beenden“ über Menü oder Dock).
        """
        if closing["ready"] or not Bridge.dirty:
            release_all_granted()
            return None

        def finish():
            done = threading.Event()
            try:
                win.evaluate_js("window.mindtoolBeforeClose ? mindtoolBeforeClose() : true",
                                callback=lambda _r: done.set())
                done.wait(5)
            except Exception:
                pass
            closing["ready"] = True
            release_all_granted()
            win.destroy()

        threading.Thread(target=finish, daemon=True).start()
        return False

    win.events.closing += on_closing
    webview.start(private_mode=False, storage_path=str(CONFIG_FILE.parent / "webview"), localization={
        "global.quitConfirmation": "Mind-Tool wirklich beenden?", "global.quit": "Beenden",
        "global.cancel": "Abbrechen", "global.saveFile": "Datei speichern",
        "cocoa.menu.about": "Über Mind-Tool", "cocoa.menu.services": "Dienste", "cocoa.menu.view": "Darstellung",
        "cocoa.menu.edit": "Bearbeiten", "cocoa.menu.hide": "Mind-Tool ausblenden",
        "cocoa.menu.hideOthers": "Andere ausblenden", "cocoa.menu.showAll": "Alle einblenden",
        "cocoa.menu.quit": "Mind-Tool beenden", "cocoa.menu.fullscreen": "Vollbildmodus",
        "cocoa.menu.cut": "Ausschneiden", "cocoa.menu.copy": "Kopieren", "cocoa.menu.paste": "Einsetzen",
        "cocoa.menu.selectAll": "Alles auswählen",
        "windows.fileFilter.allFiles": "Alle Dateien", "windows.fileFilter.otherFiles": "Andere Dateitypen",
    })
    server.shutdown()
    release_all_granted()


if __name__ == "__main__":
    main()
