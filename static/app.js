/* Mind-Tool – Frontend (ohne externe Abhängigkeiten) */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const isMac = navigator.platform.toUpperCase().includes("MAC");
const mod = (e) => (isMac ? e.metaKey : e.ctrlKey);

const state = {
  notes: [], folders: [], tags: [],
  current: null,            // {path, content, mtime}
  dirty: false, saving: false,
  mode: localStorage.getItem("mode") || "edit",
  readOnly: false,
  open: new Set(JSON.parse(localStorage.getItem("openFolders") || "[]")),
  sort: localStorage.getItem("sort") || "name",
};

const els = {
  tree: $("#tree"), editor: $("#editor"), preview: $("#preview"), title: $("#title"),
  note: $("#note"), empty: $("#empty"), saveState: $("#save-state"), modeBtn: $("#mode-btn"),
  breadcrumb: $("#breadcrumb"), noteTags: $("#note-tags"), backlinks: $("#backlinks"), outline: $("#outline"),
  searchInput: $("#search-input"), searchResults: $("#search-results"), tagList: $("#tag-list"),
};

/* ------------------------------------------------------------------ API */
async function api(method, url, body) {
  const res = await fetch(url, {
    method, headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(data.error || res.statusText); err.status = res.status; throw err; }
  return data;
}

function toast(msg, ms = 2500) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}

function modal({ html, input, buttons }) {
  return new Promise((resolve) => {
    const m = $("#modal");
    $("#modal-body").innerHTML = html + (input !== undefined ? `<input id="modal-input" value="${esc(input)}">` : "");
    const bwrap = $("#modal-buttons"); bwrap.innerHTML = "";
    const close = (val) => { m.hidden = true; document.removeEventListener("keydown", onKey, true); resolve(val); };
    const inp = $("#modal-input");
    buttons.forEach((b) => {
      const btn = document.createElement("button");
      btn.textContent = b.label; if (b.cls) btn.className = b.cls;
      btn.onclick = () => close(b.value === undefined ? null : (inp && b.value === true ? inp.value : b.value));
      bwrap.appendChild(btn);
    });
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); close(null); }
      if (e.key === "Enter" && inp && document.activeElement === inp) { e.preventDefault(); close(inp.value); }
    };
    document.addEventListener("keydown", onKey, true);
    m.hidden = false;
    if (inp) { inp.focus(); inp.select(); }
    else bwrap.lastChild?.focus();
  });
}

/* ---------------------------------------------------------------- Tree */
async function loadTree() {
  const d = await api("GET", "/api/tree");
  state.notes = d.notes; state.folders = d.folders;
  renderTree();
}

function renderTree() {
  const root = { folders: {}, notes: [] };
  const node = (path) => {
    let n = root;
    if (!path) return n;
    for (const part of path.split("/")) n = n.folders[part] ??= { folders: {}, notes: [] };
    return n;
  };
  state.folders.forEach((f) => node(f));
  state.notes.forEach((n) => { const i = n.path.lastIndexOf("/"); node(i < 0 ? "" : n.path.slice(0, i)).notes.push(n); });

  const sortNotes = (a, b) => state.sort === "mtime" ? b.mtime - a.mtime : a.title.localeCompare(b.title, "de", { numeric: true });
  const build = (n, prefix) => {
    const frag = document.createDocumentFragment();
    Object.keys(n.folders).sort((a, b) => a.localeCompare(b, "de")).forEach((name) => {
      const path = prefix ? `${prefix}/${name}` : name;
      const open = state.open.has(path);
      const item = document.createElement("div");
      item.className = "tree-item folder" + (open ? " open" : "");
      item.innerHTML = `<span class="caret">▶</span><span>${esc(name)}</span>`;
      item.dataset.folder = path;
      item.onclick = () => { open ? state.open.delete(path) : state.open.add(path); saveOpen(); renderTree(); };
      item.oncontextmenu = (e) => folderMenu(e, path);
      addDrop(item, path);
      frag.appendChild(item);
      if (open) {
        const c = document.createElement("div"); c.className = "tree-children";
        c.appendChild(build(n.folders[name], path)); frag.appendChild(c);
      }
    });
    n.notes.sort(sortNotes).forEach((note) => {
      const item = document.createElement("div");
      item.className = "tree-item note" + (state.current?.path === note.path ? " active" : "");
      item.innerHTML = `<span class="caret"></span><span>${esc(note.title)}</span>`;
      item.title = note.path; item.draggable = true;
      item.onclick = () => openNote(note.path);
      item.oncontextmenu = (e) => noteMenu(e, note.path);
      item.ondragstart = (e) => e.dataTransfer.setData("text/mindtool", note.path);
      frag.appendChild(item);
    });
    return frag;
  };
  els.tree.innerHTML = "";
  els.tree.appendChild(build(root, ""));
  addDrop(els.tree, "");
}

function addDrop(el, folder) {
  el.ondragover = (e) => { if (e.dataTransfer.types.includes("text/mindtool")) { e.preventDefault(); e.stopPropagation(); el.classList.add("drop"); } };
  el.ondragleave = () => el.classList.remove("drop");
  el.ondrop = async (e) => {
    e.preventDefault(); e.stopPropagation(); el.classList.remove("drop");
    const src = e.dataTransfer.getData("text/mindtool");
    const name = src.split("/").pop();
    const dst = folder ? `${folder}/${name}` : name;
    if (dst !== src) await doRename(src, dst);
  };
}

function saveOpen() { localStorage.setItem("openFolders", JSON.stringify([...state.open])); }

function revealInTree(path) {
  const parts = path.split("/"); parts.pop();
  let acc = ""; for (const p of parts) { acc = acc ? `${acc}/${p}` : p; state.open.add(acc); }
  saveOpen();
}

/* ---------------------------------------------------------- Kontextmenü */
function showMenu(e, items) {
  e.preventDefault(); e.stopPropagation();
  const m = $("#menu"); m.innerHTML = "";
  items.forEach(([label, fn, cls]) => {
    const d = document.createElement("div"); d.textContent = label; if (cls) d.className = cls;
    d.onclick = () => { m.hidden = true; fn(); }; m.appendChild(d);
  });
  m.hidden = false;
  m.style.left = Math.min(e.clientX, innerWidth - 200) + "px";
  m.style.top = Math.min(e.clientY, innerHeight - m.offsetHeight - 10) + "px";
}
document.addEventListener("click", () => ($("#menu").hidden = true));

function noteMenu(e, path) {
  showMenu(e, [
    ["Öffnen", () => openNote(path)],
    ["Umbenennen / Verschieben …", () => promptRename(path)],
    ["Löschen", () => deletePath(path), "danger"],
  ]);
}
function folderMenu(e, path) {
  showMenu(e, [
    ["Neue Notiz hier", () => newNote(path)],
    ["Neuer Unterordner …", () => newFolder(path)],
    ["Umbenennen / Verschieben …", () => promptRename(path)],
    ["Löschen", () => deletePath(path), "danger"],
  ]);
}

/* ----------------------------------------------------------- Notizen */
function setSaveState(text, cls = "") { els.saveState.textContent = text; els.saveState.className = cls; }

async function openNote(path, { push = true } = {}) {
  if (state.dirty) await save();
  let d;
  try { d = await api("GET", "/api/note?path=" + encodeURIComponent(path)); }
  catch (err) { toast("Notiz nicht gefunden: " + path); return; }
  state.current = { path: d.path, content: d.content, mtime: d.mtime };
  state.dirty = false;
  els.empty.hidden = true; els.note.hidden = false;
  els.title.value = d.title;
  els.editor.value = d.content;
  els.breadcrumb.textContent = d.path.replace(/\.md$/, "").split("/").join(" / ");
  setSaveState(state.readOnly ? "Nur lesen" : "Gespeichert", state.readOnly ? "ro" : "");
  renderTags(d.tags); renderBacklinks(d.backlinks); renderOutline();
  revealInTree(d.path); renderTree();
  await applyMode();
  if (push) history.replaceState(null, "", "#/" + encodeURIComponent(d.path));
  localStorage.setItem("last", d.path);
  els.note.scrollTop = 0;
  if (state.mode === "edit" && !d.content.trim()) els.editor.focus();
}

function closeNote() {
  state.current = null; state.dirty = false;
  els.note.hidden = true; els.empty.hidden = false; els.breadcrumb.textContent = "";
  els.backlinks.innerHTML = ""; els.outline.innerHTML = ""; setSaveState("");
  history.replaceState(null, "", "#");
  renderTree();
}

async function save(force = false) {
  if (!state.current || !state.dirty || state.readOnly) return;
  if (state.saving) { save._again = true; return; }
  state.saving = true;
  const content = els.editor.value;
  let problem = null;
  try {
    const r = await api("PUT", "/api/note", { path: state.current.path, content, base_mtime: state.current.mtime, force });
    state.current.mtime = r.mtime; state.current.content = content;
    if (els.editor.value === content) { state.dirty = false; setSaveState("Gespeichert"); }
    renderTags(r.tags);
    const n = state.notes.find((x) => x.path === state.current.path);
    if (n) { n.mtime = r.mtime; n.tags = r.tags; } else loadTree();
  } catch (err) {
    problem = err;
  } finally {
    state.saving = false;
  }
  if (problem?.status === 409) await conflict();
  else if (problem?.status === 423) await checkLock();
  else if (problem) { setSaveState("Fehler beim Speichern", "ro"); toast(problem.message, 5000); }
  else if (save._again) { save._again = false; save(); }
}
const saveSoon = debounce(() => save(), 800);

async function conflict() {
  const choice = await modal({
    html: "<p><b>Konflikt:</b> Diese Notiz wurde außerhalb der App (oder auf einem anderen Gerät) geändert, während du sie bearbeitet hast.</p>",
    buttons: [
      { label: "Fremde Version laden", value: "reload" },
      { label: "Meine Version behalten", value: "mine", cls: "primary" },
    ],
  });
  if (choice === "mine") await save(true);
  else if (choice === "reload") { state.dirty = false; await openNote(state.current.path); }
}

async function newNote(folder = "", name = "") {
  if (state.readOnly) return toast("Nur-Lesen-Modus");
  if (!name) name = await modal({ html: "<p>Name der neuen Notiz:</p>", input: "Unbenannt", buttons: [{ label: "Abbrechen" }, { label: "Erstellen", value: true, cls: "primary" }] });
  if (!name) return;
  const path = (folder ? folder + "/" : "") + name.trim();
  try {
    const r = await api("POST", "/api/note", { path, content: "" });
    await loadTree(); await openNote(r.path);
    if (state.mode !== "edit") toggleMode();
    els.editor.focus();
  } catch (err) { toast(err.message, 4000); }
}

async function newFolder(parent = "") {
  if (state.readOnly) return toast("Nur-Lesen-Modus");
  const name = await modal({ html: "<p>Name des neuen Ordners:</p>", input: "Neuer Ordner", buttons: [{ label: "Abbrechen" }, { label: "Erstellen", value: true, cls: "primary" }] });
  if (!name) return;
  const path = (parent ? parent + "/" : "") + name.trim();
  try { await api("POST", "/api/folder", { path }); state.open.add(path); if (parent) state.open.add(parent); saveOpen(); await loadTree(); }
  catch (err) { toast(err.message, 4000); }
}

async function dailyNote() {
  const d = new Date(); const pad = (n) => String(n).padStart(2, "0");
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const wd = d.toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  try {
    const r = await api("POST", "/api/note", { path: `Tagesnotizen/${day}`, content: `# ${wd}\n\n#tagesnotiz\n\n`, open_existing: true });
    await loadTree(); await openNote(r.path);
  } catch (err) { toast(err.message, 4000); }
}

async function doRename(oldPath, newPath) {
  if (state.dirty) await save();
  try {
    const r = await api("POST", "/api/rename", { old: oldPath, new: newPath });
    if (r.updated_links) toast(`${r.updated_links} Verweis(e) angepasst`);
    await loadTree();
    if (state.current) {
      if (state.current.path === oldPath) await openNote(r.path);
      else if (state.current.path.startsWith(oldPath + "/")) await openNote(r.path + state.current.path.slice(oldPath.length));
      else await openNote(state.current.path);
    }
    return true;
  } catch (err) { toast(err.message, 4000); return false; }
}

async function promptRename(path) {
  if (state.readOnly) return toast("Nur-Lesen-Modus");
  const isNote = path.endsWith(".md");
  const cur = isNote ? path.slice(0, -3) : path;
  const v = await modal({ html: `<p>Neuer Name bzw. Pfad (mit <code>/</code> in Ordner verschieben):</p>`, input: cur, buttons: [{ label: "Abbrechen" }, { label: "Umbenennen", value: true, cls: "primary" }] });
  if (v && v.trim() && v.trim() !== cur) await doRename(path, v.trim());
}

async function deletePath(path) {
  if (state.readOnly) return toast("Nur-Lesen-Modus");
  const ok = await modal({ html: `<p><b>${esc(path)}</b> in den Papierkorb (<code>.trash</code> im Vault) verschieben?</p>`, buttons: [{ label: "Abbrechen" }, { label: "Löschen", value: true, cls: "danger" }] });
  if (!ok) return;
  try {
    await api("DELETE", "/api/note?path=" + encodeURIComponent(path));
    if (state.current && (state.current.path === path || state.current.path.startsWith(path + "/"))) { state.dirty = false; closeNote(); }
    await loadTree(); toast("In den Papierkorb verschoben");
  } catch (err) { toast(err.message, 4000); }
}

async function renameFromTitle() {
  if (!state.current) return;
  const t = els.title.value.trim().replace(/[\\/:*?"<>|]/g, "-");
  const oldTitle = state.current.path.split("/").pop().slice(0, -3);
  if (!t || t === oldTitle) { els.title.value = oldTitle; return; }
  if (state.readOnly) { els.title.value = oldTitle; return toast("Nur-Lesen-Modus"); }
  const dir = state.current.path.includes("/") ? state.current.path.slice(0, state.current.path.lastIndexOf("/") + 1) : "";
  if (!(await doRename(state.current.path, dir + t))) els.title.value = oldTitle;
}

/* ------------------------------------------------------- Lesen/Bearbeiten */
async function applyMode() {
  const read = state.mode === "read";
  els.modeBtn.textContent = read ? "Bearbeiten" : "Lesen";
  els.editor.hidden = read; els.preview.hidden = !read;
  if (read) await renderPreview(); else autoGrow();
}
async function toggleMode() {
  state.mode = state.mode === "read" ? "edit" : "read";
  localStorage.setItem("mode", state.mode);
  await applyMode();
  if (state.mode === "edit") els.editor.focus();
}
async function renderPreview() {
  if (!state.current) return;
  const { html } = await api("POST", "/api/render", { content: els.editor.value });
  els.preview.innerHTML = html;
}

els.preview.addEventListener("click", async (e) => {
  const a = e.target.closest("a");
  if (a?.classList.contains("wikilink")) { e.preventDefault(); return followLink(a.dataset.target); }
  if (a?.classList.contains("tag")) { e.preventDefault(); return searchFor("#" + a.dataset.tag); }
  if (a && a.getAttribute("href")?.startsWith("#") && !a.classList.length) {
    e.preventDefault(); document.getElementById(a.getAttribute("href").slice(1))?.scrollIntoView({ behavior: "smooth" }); return;
  }
  if (a && /^https?:/.test(a.href)) { a.target = "_blank"; a.rel = "noopener"; }
});
els.preview.addEventListener("change", (e) => {
  if (!e.target.classList.contains("task") || state.readOnly) { if (state.readOnly) e.target.checked = !e.target.checked; return; }
  toggleTask(+e.target.dataset.task, e.target.checked);
});

function toggleTask(n, checked) {
  const lines = els.editor.value.split("\n");
  let fence = false, count = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) { fence = !fence; continue; }
    if (fence) continue;
    const m = lines[i].match(/^(\s*(?:[-*+]|\d+[.)])\s+)\[( |x|X)\]/);
    if (m) {
      if (count === n) { lines[i] = m[1] + (checked ? "[x]" : "[ ]") + lines[i].slice(m[0].length); break; }
      count++;
    }
  }
  els.editor.value = lines.join("\n");
  markDirty();
}

async function followLink(target) {
  const exists = state.notes.find((n) => n.path === target);
  if (exists) return openNote(target);
  if (state.readOnly) return toast("Notiz existiert nicht (Nur-Lesen-Modus)");
  const r = await api("POST", "/api/note", { path: target, content: "", open_existing: true });
  await loadTree(); await openNote(r.path);
}

/* ------------------------------------------------- Tags, Backlinks, Gliederung */
function renderTags(tags) {
  els.noteTags.innerHTML = (tags || []).map((t) => `<span class="chip" data-tag="${esc(t)}">#${esc(t)}</span>`).join("");
}
els.noteTags.addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) searchFor("#" + c.dataset.tag); });

function renderBacklinks(bl) {
  els.backlinks.innerHTML = bl.length
    ? bl.map((b) => `<div class="bl" data-path="${esc(b.path)}"><div>${esc(b.title)}</div><div class="ctx">${esc(b.context)}</div></div>`).join("")
    : `<div class="muted">Keine Notiz verlinkt hierher.</div>`;
}
els.backlinks.addEventListener("click", (e) => { const b = e.target.closest(".bl"); if (b) openNote(b.dataset.path); });

function headings() {
  const out = []; let fence = false; let pos = 0;
  for (const line of els.editor.value.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && line.match(/^(#{1,6})\s+(.+)$/);
    if (m) out.push({ level: m[1].length, text: m[2].replace(/#+\s*$/, "").trim(), pos });
    pos += line.length + 1;
  }
  return out;
}
function renderOutline() {
  const hs = headings();
  els.outline.innerHTML = hs.length
    ? hs.map((h, i) => `<div class="ol" data-i="${i}" style="padding-left:${(h.level - 1) * 12 + 6}px">${esc(h.text)}</div>`).join("")
    : `<div class="muted">Keine Überschriften.</div>`;
}
const renderOutlineSoon = debounce(renderOutline, 400);
els.outline.addEventListener("click", (e) => {
  const o = e.target.closest(".ol"); if (!o) return;
  const i = +o.dataset.i, h = headings()[i];
  if (state.mode === "read") { $$("h1,h2,h3,h4,h5,h6", els.preview)[i]?.scrollIntoView({ behavior: "smooth" }); return; }
  const { top } = caretCoords(els.editor, h.pos);
  els.note.scrollTo({ top: els.editor.offsetTop + top - 40, behavior: "smooth" });
  els.editor.focus({ preventScroll: true }); els.editor.setSelectionRange(h.pos, h.pos);
});

/* --------------------------------------------------------------- Editor */
function autoGrow() {
  const st = els.note.scrollTop;
  els.editor.style.height = "auto";
  els.editor.style.height = els.editor.scrollHeight + "px";
  els.note.scrollTop = st;
}
function markDirty() {
  if (state.readOnly) return;
  state.dirty = true; setSaveState("Ungespeichert …", "dirty");
  saveSoon(); renderOutlineSoon();
  if (state.mode === "read") renderPreview();
}

els.editor.addEventListener("input", () => { autoGrow(); markDirty(); updateSuggest(); });
els.editor.addEventListener("keydown", (e) => {
  if (!$("#suggest").hidden && suggestKey(e)) return;
  const ta = els.editor;
  if (e.key === "Tab") {
    e.preventDefault();
    const s = ta.selectionStart, v = ta.value, ls = v.lastIndexOf("\n", s - 1) + 1;
    if (e.shiftKey) {
      if (v.slice(ls).startsWith("\t")) { ta.setRangeText("", ls, ls + 1, "preserve"); }
      else if (v.slice(ls).startsWith("    ")) { ta.setRangeText("", ls, ls + 4, "preserve"); }
    } else if (/^\s*([-*+]|\d+[.)])\s/.test(v.slice(ls, s + 50))) { ta.setRangeText("\t", ls, ls, "preserve"); }
    else ta.setRangeText("\t", s, ta.selectionEnd, "end");
    autoGrow(); markDirty();
  } else if (e.key === "Enter" && !e.shiftKey && !mod(e)) {
    // Listen fortsetzen
    const s = ta.selectionStart, v = ta.value, ls = v.lastIndexOf("\n", s - 1) + 1, line = v.slice(ls, s);
    const m = line.match(/^(\s*)([-*+]|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?/);
    if (!m) return;
    e.preventDefault();
    if (line.trim() === m[0].trim()) { ta.setRangeText("", ls, s, "end"); }  // leeres Listenelement beendet die Liste
    else {
      const bullet = m[3] ? `${+m[3] + 1}${m[4]}` : m[2];
      ta.setRangeText(`\n${m[1]}${bullet}${m[5]}${m[6] ? "[ ] " : ""}`, s, ta.selectionEnd, "end");
    }
    autoGrow(); markDirty();
  } else if (mod(e) && (e.key === "b" || e.key === "i")) {
    e.preventDefault();
    const w = e.key === "b" ? "**" : "*", s = ta.selectionStart, en = ta.selectionEnd;
    ta.setRangeText(w + ta.value.slice(s, en) + w, s, en, "select");
    if (s === en) ta.setSelectionRange(s + w.length, s + w.length);
    markDirty();
  } else if (mod(e) && e.key === "k") {
    e.preventDefault();
    const s = ta.selectionStart, en = ta.selectionEnd;
    ta.setRangeText(`[[${ta.value.slice(s, en)}]]`, s, en, "end");
    ta.setSelectionRange(en + 2, en + 2); markDirty(); updateSuggest();
  }
});
els.editor.addEventListener("blur", () => setTimeout(() => ($("#suggest").hidden = true), 150));
els.editor.addEventListener("paste", () => setTimeout(autoGrow, 0));

els.title.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); els.editor.focus(); } });
els.title.addEventListener("blur", renameFromTitle);
els.modeBtn.onclick = toggleMode;
$("#more-btn").onclick = (e) => {
  if (!state.current) return;
  const p = state.current.path;
  showMenu(e, [
    ["Umbenennen / Verschieben …", () => promptRename(p)],
    ["Markdown-Pfad kopieren", () => navigator.clipboard?.writeText(p).then(() => toast("Kopiert"))],
    ["Schrift: Monospace an/aus", () => { els.editor.classList.toggle("mono"); localStorage.setItem("mono", els.editor.classList.contains("mono") ? "1" : ""); autoGrow(); }],
    ["Löschen", () => deletePath(p), "danger"],
  ]);
};

/* --------------------------------------- Autovervollständigung [[ und # */
function caretCoords(ta, pos) {
  const div = document.createElement("div"), cs = getComputedStyle(ta);
  ["boxSizing", "width", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "paddingTop", "paddingLeft",
    "paddingRight", "paddingBottom", "borderTopWidth", "borderLeftWidth", "tabSize", "textIndent"].forEach((p) => (div.style[p] = cs[p]));
  Object.assign(div.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre-wrap", overflowWrap: "break-word", top: "0", left: "-9999px" });
  div.textContent = ta.value.slice(0, pos);
  const span = document.createElement("span"); span.textContent = ta.value.slice(pos) || "."; div.appendChild(span);
  document.body.appendChild(div);
  const r = { top: span.offsetTop, left: span.offsetLeft, lh: parseFloat(cs.lineHeight) || 24 };
  div.remove(); return r;
}

const sug = { items: [], sel: 0, kind: null, start: 0 };
function updateSuggest() {
  const ta = els.editor, s = ta.selectionStart, before = ta.value.slice(Math.max(0, s - 100), s);
  const box = $("#suggest");
  let m;
  if ((m = before.match(/\[\[([^\[\]\n|#]*)$/))) {
    const q = m[1].toLowerCase();
    sug.kind = "link"; sug.start = s - m[1].length;
    sug.items = state.notes.map((n) => ({ label: n.title, sub: n.path, score: fuzzy(q, n.title.toLowerCase()) }))
      .filter((x) => x.score > -1).sort((a, b) => b.score - a.score).slice(0, 12);
    if (q && !state.notes.some((n) => n.title.toLowerCase() === q)) sug.items.push({ label: m[1], sub: "neue Notiz", create: true });
  } else if ((m = before.match(/(?:^|[\s(])#([\w\-/äöüÄÖÜß]+)$/))) {
    const q = m[1].toLowerCase();
    sug.kind = "tag"; sug.start = s - m[1].length;
    sug.items = state.tags.filter((t) => t.tag.toLowerCase().includes(q) && t.tag.toLowerCase() !== q)
      .slice(0, 12).map((t) => ({ label: t.tag, sub: t.count }));
  } else { box.hidden = true; return; }
  if (!sug.items.length) { box.hidden = true; return; }
  sug.sel = 0; drawSuggest();
  const c = caretCoords(ta, s), r = ta.getBoundingClientRect();
  box.style.left = Math.min(r.left + c.left, innerWidth - 380) + "px";
  const y = r.top + c.top + c.lh - ta.scrollTop;
  box.style.top = (y + 250 > innerHeight ? y - c.lh - Math.min(box.offsetHeight, 240) - 4 : y + 2) + "px";
}
function drawSuggest() {
  const box = $("#suggest"); box.hidden = false;
  box.innerHTML = sug.items.map((it, i) =>
    `<div class="${i === sug.sel ? "sel" : ""}" data-i="${i}">${sug.kind === "tag" ? "#" : ""}${esc(it.label)} <span class="muted">${esc(it.sub ?? "")}</span></div>`).join("");
  box.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
}
$("#suggest").addEventListener("mousedown", (e) => { const d = e.target.closest("[data-i]"); if (d) { e.preventDefault(); acceptSuggest(+d.dataset.i); } });
function suggestKey(e) {
  if (e.key === "ArrowDown") { sug.sel = (sug.sel + 1) % sug.items.length; drawSuggest(); }
  else if (e.key === "ArrowUp") { sug.sel = (sug.sel - 1 + sug.items.length) % sug.items.length; drawSuggest(); }
  else if (e.key === "Enter" || e.key === "Tab") acceptSuggest(sug.sel);
  else if (e.key === "Escape") $("#suggest").hidden = true;
  else return false;
  e.preventDefault(); return true;
}
function acceptSuggest(i) {
  const ta = els.editor, it = sug.items[i], s = ta.selectionStart;
  if (sug.kind === "link") {
    const closing = ta.value.slice(s, s + 2) === "]]" ? "" : "]]";
    ta.setRangeText(it.label + closing, sug.start, s, "end");
    if (!closing) ta.setSelectionRange(ta.selectionEnd + 2, ta.selectionEnd + 2);
  } else ta.setRangeText(it.label + " ", sug.start, s, "end");
  $("#suggest").hidden = true; autoGrow(); markDirty();
}
function fuzzy(q, s) {
  if (!q) return 0;
  if (s.startsWith(q)) return 100 - s.length / 100;
  const idx = s.indexOf(q); if (idx >= 0) return 50 - idx;
  let j = 0, score = 0;
  for (let i = 0; i < s.length && j < q.length; i++) if (s[i] === q[j]) { j++; score++; }
  return j === q.length ? score - s.length / 10 : -1;
}

/* --------------------------------------------------------------- Suche */
function showPane(name) {
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.pane === name));
  $$(".pane").forEach((p) => p.classList.toggle("active", p.id === "pane-" + name));
  if (name === "tags") loadTags();
  if (name === "search") els.searchInput.focus();
  document.body.classList.add("show-left");
}
$$(".tab").forEach((t) => (t.onclick = () => showPane(t.dataset.pane)));

function searchFor(q) { showPane("search"); els.searchInput.value = q; runSearch(); }

const runSearch = debounce(async () => {
  const q = els.searchInput.value.trim();
  if (!q) { els.searchResults.innerHTML = ""; return; }
  const { results, words } = await api("GET", "/api/search?q=" + encodeURIComponent(q));
  const hl = (s) => {
    let h = esc(s);
    words.filter(Boolean).forEach((w) => { h = h.replace(new RegExp(esc(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), (x) => `<mark>${x}</mark>`); });
    return h;
  };
  els.searchResults.innerHTML = `<div class="count">${results.length} Treffer</div>` + results.map((r) =>
    `<div class="result" data-path="${esc(r.path)}"><div class="r-title">${hl(r.title)}</div>` +
    (r.path.includes("/") ? `<div class="r-path">${esc(r.path.slice(0, r.path.lastIndexOf("/")))}</div>` : "") +
    r.snippets.map((s) => `<div class="r-snip">${hl(s)}</div>`).join("") + `</div>`).join("");
}, 180);
els.searchInput.addEventListener("input", runSearch);
els.searchResults.addEventListener("click", (e) => { const r = e.target.closest(".result"); if (r) openNote(r.dataset.path); });

async function loadTags() {
  state.tags = await api("GET", "/api/tags");
  const f = $("#tag-filter").value.toLowerCase();
  els.tagList.innerHTML = state.tags.filter((t) => t.tag.toLowerCase().includes(f)).map((t) =>
    `<div class="tag-row${t.tag.includes("/") ? " child" : ""}" data-tag="${esc(t.tag)}"><span>#${esc(t.tag)}</span><span class="n">${t.count}</span></div>`).join("")
    || `<div class="muted" style="padding:8px">Noch keine Tags. Schreib z. B. #idee in eine Notiz.</div>`;
}
$("#tag-filter").addEventListener("input", loadTags);
els.tagList.addEventListener("click", (e) => { const r = e.target.closest(".tag-row"); if (r) searchFor("#" + r.dataset.tag); });

/* -------------------------------------------------- Schnell öffnen (⌘O) */
const pal = { items: [], sel: 0 };
function openPalette() {
  $("#palette").hidden = false; const inp = $("#palette-input"); inp.value = ""; inp.focus(); drawPalette();
}
function closePalette() { $("#palette").hidden = true; }
function drawPalette() {
  const q = $("#palette-input").value.trim().toLowerCase();
  const recent = [...state.notes].sort((a, b) => b.mtime - a.mtime);
  pal.items = (q ? state.notes.map((n) => ({ n, s: Math.max(fuzzy(q, n.title.toLowerCase()), fuzzy(q, n.path.toLowerCase()) - 5) }))
    .filter((x) => x.s > -1).sort((a, b) => b.s - a.s).map((x) => x.n) : recent).slice(0, 30);
  pal.sel = 0; renderPal(q);
}
function renderPal(q) {
  q = q ?? $("#palette-input").value.trim();
  $("#palette-list").innerHTML = pal.items.map((n, i) =>
    `<div class="pl-item${i === pal.sel ? " sel" : ""}" data-i="${i}"><span>${esc(n.title)}</span><span class="p">${esc(n.path.includes("/") ? n.path.slice(0, n.path.lastIndexOf("/")) : "")}</span></div>`).join("")
    + (q ? `<div class="pl-item${pal.items.length === 0 ? " sel" : ""}" data-new="1"><span>＋ „${esc(q)}“ neu anlegen</span><span class="p">⇧↵</span></div>` : "");
  $("#palette-list .sel")?.scrollIntoView({ block: "nearest" });
}
$("#palette-input").addEventListener("input", () => drawPalette());
$("#palette-input").addEventListener("keydown", async (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); pal.sel = Math.min(pal.sel + 1, pal.items.length - 1); renderPal(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); pal.sel = Math.max(pal.sel - 1, 0); renderPal(); }
  else if (e.key === "Escape") closePalette();
  else if (e.key === "Enter") {
    e.preventDefault(); const q = e.target.value.trim(); closePalette();
    if ((e.shiftKey || !pal.items.length) && q) newNote("", q); else if (pal.items[pal.sel]) openNote(pal.items[pal.sel].path);
  }
});
$("#palette-list").addEventListener("click", (e) => {
  const it = e.target.closest(".pl-item"); if (!it) return; closePalette();
  if (it.dataset.new) newNote("", $("#palette-input").value.trim()); else openNote(pal.items[+it.dataset.i].path);
});
$("#palette").addEventListener("mousedown", (e) => { if (e.target.id === "palette") closePalette(); });

/* ----------------------------------------------------- Befehle & Tasten */
const commands = {
  new: () => newNote(), quick: openPalette, daily: dailyNote, folder: () => newFolder(),
  theme: () => { document.documentElement.classList.toggle("light"); localStorage.setItem("theme", document.documentElement.classList.contains("light") ? "light" : "dark"); },
};
document.addEventListener("click", (e) => {
  const c = e.target.closest("[data-cmd]"); if (!c) return; e.preventDefault(); commands[c.dataset.cmd]?.();
});
document.addEventListener("keydown", (e) => {
  if (!mod(e)) { if (e.key === "Escape") document.body.classList.remove("show-left"); return; }
  const k = e.key.toLowerCase();
  if (k === "o" || k === "p") { e.preventDefault(); openPalette(); }
  else if (k === "n") { e.preventDefault(); newNote(); }
  else if (k === "e") { e.preventDefault(); toggleMode(); }
  else if (k === "s") { e.preventDefault(); save(); }
  else if (k === "f" && e.shiftKey) { e.preventDefault(); showPane("search"); els.searchInput.select(); }
});
$("#sort").value = state.sort;
$("#sort").onchange = (e) => { state.sort = e.target.value; localStorage.setItem("sort", state.sort); renderTree(); };
window.addEventListener("hashchange", () => {
  const p = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  if (p && p !== state.current?.path) openNote(p, { push: false });
});

/* --------------------------------------------- Sperre / mehrere Geräte */
function setReadOnly(ro) {
  state.readOnly = ro;
  els.editor.readOnly = ro; els.title.readOnly = ro;
  if (state.current) setSaveState(ro ? "Nur lesen" : "Gespeichert", ro ? "ro" : "");
}
function ago(s) { return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`; }

async function checkLock() {
  let st;
  try { st = await api("POST", "/api/lock/heartbeat"); } catch { return; }
  if (st.state !== "foreign") {
    if (state.readOnly) { setReadOnly(false); state.lockDeclined = false; toast("Vault ist wieder frei – Bearbeiten möglich", 4000); }
    return;
  }
  setReadOnly(true);
  if (state.lockDeclined || state.lockPrompt) return;
  state.lockPrompt = true;
  const where = st.same_host ? "in einem anderen Fenster/Prozess auf diesem Gerät" : `auf dem Gerät „${esc(st.other)}“`;
  const choice = await modal({
    html: `<p><b>Vault wird gerade woanders benutzt.</b></p><p>Mind-Tool ist ${where} geöffnet (letztes Lebenszeichen vor ${ago(st.age)}).</p>
           <p>Damit sich Änderungen nicht überschneiden, schließe die App dort – oder übernimm den Vault hier. Das andere Gerät wechselt dann in den Nur-Lesen-Modus.</p>`,
    buttons: [{ label: "Nur lesen", value: "ro" }, { label: "Hier übernehmen", value: "take", cls: "primary" }],
  });
  state.lockPrompt = false;
  if (choice === "take") {
    await api("POST", "/api/lock/takeover"); setReadOnly(false); toast("Vault übernommen");
    if (state.dirty) await save();
  } else state.lockDeclined = true;
}

/* Fremde Änderungen (Sync, andere Programme) erkennen */
async function pollChanges() {
  if (!state.current || state.dirty || state.saving || document.hidden) return;
  try {
    const { mtime } = await api("GET", "/api/mtime?path=" + encodeURIComponent(state.current.path));
    if (mtime === null) { toast("Notiz wurde extern gelöscht oder verschoben"); closeNote(); loadTree(); }
    else if (Math.abs(mtime - state.current.mtime) > 0.001) {
      const pos = els.editor.selectionStart; const st = els.note.scrollTop;
      await openNote(state.current.path); els.note.scrollTop = st; els.editor.setSelectionRange(pos, pos);
      toast("Notiz wurde extern geändert – neu geladen");
    }
  } catch {}
}

window.addEventListener("beforeunload", () => {
  if (state.dirty && state.current && !state.readOnly) {
    fetch("/api/note", { method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: state.current.path, content: els.editor.value, base_mtime: state.current.mtime }) });
  }
  if (!state.readOnly) navigator.sendBeacon("/api/lock/release");
});
document.addEventListener("visibilitychange", () => { if (document.hidden) save(); else { loadTree(); pollChanges(); checkLock(); } });

/* ---------------------------------------------------------------- Start */
(async function init() {
  const theme = localStorage.getItem("theme") || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  if (theme === "light") document.documentElement.classList.add("light");
  if (localStorage.getItem("mono")) els.editor.classList.add("mono");
  const info = await api("GET", "/api/info");
  $("#vault-info").textContent = `Vault: ${info.vault}`; $("#vault-info").title = info.vault;
  checkLock();
  await loadTree();
  state.tags = await api("GET", "/api/tags");
  const fromHash = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  const start = [fromHash, localStorage.getItem("last")].find((p) => p && state.notes.some((n) => n.path === p))
    || state.notes.find((n) => n.title === "Willkommen")?.path || state.notes[0]?.path;
  if (start) await openNote(start);
  setInterval(pollChanges, 4000);
  setInterval(checkLock, 60000);
  setInterval(async () => { if (!document.hidden) { await loadTree(); state.tags = await api("GET", "/api/tags"); } }, 20000);
})();
