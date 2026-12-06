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
  mode: localStorage.getItem("mode") || "read",   // bevorzugte Ansicht
  view: "read",              // tatsächliche Ansicht der aktuellen Notiz
  locked: false,             // halte ich die Bearbeitungssperre der aktuellen Notiz?
  foreign: null,             // Sperre durch jemand anderen: {user, host, since, age}
  lastActivity: Date.now(),
  host: "",
  open: new Set(JSON.parse(localStorage.getItem("openFolders") || "[]")),
  sort: localStorage.getItem("sort") || "name",
};

// Jeder Browser-Tab ist ein eigener "Client" – Sperren gehören immer genau einem Tab.
const CLIENT = sessionStorage.getItem("client") || (() => {
  const id = (crypto.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36));
  sessionStorage.setItem("client", id); return id;
})();
const userName = () => localStorage.getItem("user") || state.host || "";
const idleMinutes = () => +localStorage.getItem("idle") || 10;

const els = {
  tree: $("#tree"), editor: $("#editor"), preview: $("#preview"), title: $("#title"),
  note: $("#note"), empty: $("#empty"), saveState: $("#save-state"), modeBtn: $("#mode-btn"),
  breadcrumb: $("#breadcrumb"), noteTags: $("#note-tags"), backlinks: $("#backlinks"), outline: $("#outline"),
  searchInput: $("#search-input"), searchResults: $("#search-results"), tagList: $("#tag-list"),
  lockBanner: $("#lock-banner"),
};

/* ------------------------------------------------------------------ API */
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), "X-Client": CLIENT, "X-User": encodeURIComponent(userName()) },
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
      const lk = note.lock;
      item.innerHTML = `<span class="caret"></span><span class="nt">${esc(note.title)}</span>` + (lk
        ? `<span class="lk${lk.mine ? " mine" : ""}" title="${lk.mine ? "Du bearbeitest diese Notiz" : `Wird bearbeitet von ${esc(lk.user)} (${esc(lk.host)})`}">✎</span>` : "");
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
  if (state.current && state.current.path !== path) await releaseLock();
  let d;
  try { d = await api("GET", "/api/note?path=" + encodeURIComponent(path)); }
  catch (err) { toast("Notiz nicht gefunden: " + path); return; }
  if (state.current?.path !== d.path) state.locked = false;
  state.current = { path: d.path, content: d.content, mtime: d.mtime };
  state.dirty = false;
  state.foreign = state.locked ? null : d.lock;
  els.empty.hidden = true; els.note.hidden = false;
  els.title.value = d.title;
  els.editor.value = d.content;
  els.breadcrumb.textContent = d.path.replace(/\.md$/, "").split("/").join(" / ");
  renderTags(d.tags); renderBacklinks(d.backlinks); renderOutline();
  if (state.locked) state.view = "edit";
  else if (state.mode === "edit" && !state.foreign && (await acquireLock())) state.view = "edit";
  else state.view = "read";
  await applyView();
  revealInTree(d.path); loadTree();
  if (push) history.replaceState(null, "", "#/" + encodeURIComponent(d.path));
  localStorage.setItem("last", d.path);
  els.note.scrollTop = 0;
  if (state.view === "edit" && !d.content.trim()) els.editor.focus();
}

function closeNote() {
  releaseLock();
  state.current = null; state.dirty = false; state.foreign = null;
  els.lockBanner.hidden = true;
  $("#formatbar").hidden = true;
  els.note.hidden = true; els.empty.hidden = false; els.breadcrumb.textContent = "";
  els.backlinks.innerHTML = ""; els.outline.innerHTML = ""; setSaveState("");
  history.replaceState(null, "", "#");
  renderTree();
}

async function save(force = false) {
  if (!state.current || !state.dirty || state.foreign) return;
  if (state.saving) { save._again = true; return; }
  state.saving = true;
  const content = els.editor.value;
  let problem = null;
  try {
    const r = await api("PUT", "/api/note", { path: state.current.path, content, base_mtime: state.current.mtime, force });
    state.current.mtime = r.mtime; state.current.content = content;
    state.saveCount = (state.saveCount || 0) + 1;
    if (els.editor.value === content) { state.dirty = false; updateSaveState(); }
    renderTags(r.tags);
    const n = state.notes.find((x) => x.path === state.current.path);
    if (n) { n.mtime = r.mtime; n.tags = r.tags; } else loadTree();
  } catch (err) {
    problem = err;
  } finally {
    state.saving = false;
  }
  if (problem?.status === 409) await conflict();
  else if (problem?.status === 423) await lockLost(null, problem.message);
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
  if (!name) name = await modal({ html: "<p>Name der neuen Notiz:</p>", input: "Unbenannt", buttons: [{ label: "Abbrechen" }, { label: "Erstellen", value: true, cls: "primary" }] });
  if (!name) return;
  const path = (folder ? folder + "/" : "") + name.trim();
  try {
    const r = await api("POST", "/api/note", { path, content: "" });
    await loadTree();
    state.mode = "edit"; localStorage.setItem("mode", "edit");
    await openNote(r.path);
    if (state.view === "edit") els.editor.focus();
  } catch (err) { toast(err.message, 4000); }
}

async function newFolder(parent = "") {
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
    if (r.updated_links || r.skipped_links) toast(`${r.updated_links} Verweis(e) angepasst` +
      (r.skipped_links ? ` – ${r.skipped_links} Notiz(en) werden gerade bearbeitet und wurden ausgelassen` : ""), 5000);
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
  const isNote = path.endsWith(".md");
  const cur = isNote ? path.slice(0, -3) : path;
  const v = await modal({ html: `<p>Neuer Name bzw. Pfad (mit <code>/</code> in Ordner verschieben):</p>`, input: cur, buttons: [{ label: "Abbrechen" }, { label: "Umbenennen", value: true, cls: "primary" }] });
  if (v && v.trim() && v.trim() !== cur) await doRename(path, v.trim());
}

async function deletePath(path) {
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
  if (!state.locked) { els.title.value = oldTitle; return toast("Zum Umbenennen zuerst „Bearbeiten“ wählen"); }
  const dir = state.current.path.includes("/") ? state.current.path.slice(0, state.current.path.lastIndexOf("/") + 1) : "";
  if (!(await doRename(state.current.path, dir + t))) els.title.value = oldTitle;
}

/* ------------------------------------------------------- Lesen/Bearbeiten */
async function applyView() {
  const read = state.view === "read";
  els.modeBtn.textContent = read ? "✎ Bearbeiten" : "✓ Fertig";
  els.modeBtn.title = read ? "Zum Bearbeiten öffnen – sperrt die Notiz für andere (⌘/Strg+E)"
                           : "Bearbeitung beenden und Notiz für andere freigeben (⌘/Strg+E)";
  els.editor.hidden = read; els.preview.hidden = !read;
  els.editor.readOnly = !state.locked; els.title.readOnly = !state.locked;
  $("#formatbar").hidden = !state.current;
  $("#formatbar").classList.toggle("inactive", read);
  $("#formatbar").title = read ? "Ein Klick auf ein Werkzeug öffnet die Notiz zum Bearbeiten" : "";
  renderLockBanner(); updateSaveState();
  if (read) await renderPreview(); else autoGrow();
}
async function toggleMode() {
  if (!state.current) return;
  if (state.view === "edit") {
    await save(); await releaseLock();
    state.view = state.mode = "read";
  } else {
    if (!(await startEditing())) return;
    state.mode = "edit";
  }
  localStorage.setItem("mode", state.mode);
  await applyView();
  if (state.view === "edit") els.editor.focus();
  loadTree();
}
async function renderPreview() {
  if (!state.current) return;
  const { html } = await api("POST", "/api/render", { content: els.editor.value, path: state.current.path });
  els.preview.innerHTML = html;
  addCopyButtons();
}

els.preview.addEventListener("click", async (e) => {
  const a = e.target.closest("a");
  if (a?.classList.contains("wikilink")) { e.preventDefault(); return followLink(a.dataset.target); }
  if (a?.classList.contains("tag")) { e.preventDefault(); return searchFor("#" + a.dataset.tag); }
  if (a && a.getAttribute("href")?.startsWith("#") && !a.classList.length) {
    e.preventDefault(); document.getElementById(a.getAttribute("href").slice(1))?.scrollIntoView({ behavior: "smooth" }); return;
  }
  if (a?.classList.contains("filelink")) { e.preventDefault(); return openLocal({ path: a.getAttribute("href") }); }
  if (a?.classList.contains("attachment")) {
    const ext = (a.dataset.file.split(".").pop() || "").toLowerCase();
    if (!BROWSER_EXT.has(ext) && state.local) { e.preventDefault(); return openLocal({ vault_path: a.dataset.file }); }
    return;  // Bilder/PDFs zeigt der Browser in einem neuen Tab, andere werden heruntergeladen
  }
  if (a && /^https?:/.test(a.href)) { a.target = "_blank"; a.rel = "noopener"; }
});
els.preview.addEventListener("change", (e) => {
  if (!e.target.classList.contains("task")) return;
  if (state.foreign) { e.target.checked = !e.target.checked; return toast(`${state.foreign.user} bearbeitet diese Notiz gerade`); }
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
  if (state.view === "read") { $$("h1,h2,h3,h4,h5,h6", els.preview)[i]?.scrollIntoView({ behavior: "smooth" }); return; }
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
  if (state.foreign) return;
  state.dirty = true; state.lastActivity = Date.now(); setSaveState("Ungespeichert …", "dirty");
  saveSoon(); renderOutlineSoon();
  if (state.view === "read") renderPreview();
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
  } else if (mod(e) && !e.shiftKey && (e.key === "b" || e.key === "i")) {
    e.preventDefault();
    wrap(e.key === "b" ? "**" : "*");
  } else if (mod(e) && e.key === "k") {
    e.preventDefault();
    wikiLink();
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
    ...(state.foreign ? [["Bearbeitung übernehmen …", () => toggleMode()]] : []),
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
  new: () => newNote(), quick: openPalette, daily: dailyNote, folder: () => newFolder(), settings: () => openSettings(),
  theme: () => { document.documentElement.classList.toggle("light"); localStorage.setItem("theme", document.documentElement.classList.contains("light") ? "light" : "dark"); },
};
document.addEventListener("click", (e) => {
  const c = e.target.closest("[data-cmd]"); if (!c) return; e.preventDefault(); commands[c.dataset.cmd]?.();
});
document.addEventListener("keydown", (e) => {
  if (!mod(e)) {
    if (e.key === "Escape") { document.body.classList.remove("show-left"); if (!$("#settings").hidden) $("#settings").hidden = true; if (!$("#filedlg").hidden) closeFileDialog(); }
    return;
  }
  const k = e.key.toLowerCase();
  // Mac-App: das Fenster hat kein „Widerrufen“ im Menü – ⌘Z / ⌘⇧Z hier selbst ausführen
  if (k === "z" && isMac && window.pywebview && !e.altKey) {
    e.preventDefault(); document.execCommand(e.shiftKey ? "redo" : "undo"); return;
  }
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

/* ------------------------------------------- Sperren pro Notiz (Team) */
function ago(s) { return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`; }
function clock(ts) { return ts ? new Date(ts * 1000).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) : "?"; }

async function acquireLock(force = false) {
  if (!state.current) return false;
  try {
    const r = await api("POST", "/api/lock", { path: state.current.path, force });
    if (r.ok) { state.locked = true; state.foreign = null; state.lastActivity = Date.now(); return true; }
    state.foreign = r.lock; return false;
  } catch (err) { toast(err.message, 4000); return false; }
}

async function releaseLock() {
  if (!state.locked || !state.current) return;
  const path = state.current.path;
  state.locked = false;
  try { await api("POST", "/api/lock/release", { path }); } catch {}
}

async function startEditing() {
  if (await acquireLock()) { state.view = "edit"; return true; }
  const f = state.foreign;
  if (!f) return false;
  await applyView();
  const choice = await modal({
    html: `<p><b>Diese Notiz wird gerade bearbeitet.</b></p>
      <p><b>${esc(f.user)}</b> (${esc(f.host)}) arbeitet seit ${clock(f.since)} Uhr daran – letztes Lebenszeichen vor ${ago(f.age)}.</p>
      <p>Du kannst die Notiz weiter lesen; Änderungen erscheinen automatisch. Übernimm die Bearbeitung nur, wenn ${esc(f.user)} nicht mehr daran arbeitet. Ungespeicherte Änderungen dort werden dann als Konfliktkopie gesichert.</p>`,
    buttons: [{ label: "Nur lesen", value: "read" }, { label: "Trotzdem übernehmen", value: "take", cls: "danger" }],
  });
  if (choice === "take" && (await acquireLock(true))) { state.view = "edit"; return true; }
  return false;
}

/* Jemand anderes hat die Sperre übernommen → eigene Änderungen retten */
async function lockLost(info, message) {
  if (!state.current || state.lostHandling) return;
  state.lostHandling = true;
  try {
    const cur = state.current, wasDirty = state.dirty, content = els.editor.value;
    state.locked = false; state.dirty = false;
    let copy = "";
    if (wasDirty) {
      const d = new Date(), pad = (n) => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`;
      const who = userName().replace(/[\\/:*?"<>|]/g, "-");
      try { copy = (await api("POST", "/api/note", { path: `${cur.path.slice(0, -3)} (Konflikt ${who} ${stamp})`, content })).path; } catch {}
    }
    await openNote(cur.path);
    if (info) state.foreign = info;
    await applyView();
    const who = state.foreign ? `<b>${esc(state.foreign.user)}</b> (${esc(state.foreign.host)})` : "Jemand anderes";
    await modal({
      html: `<p><b>Bearbeitung beendet</b></p><p>${message && !info ? esc(message) : `${who} hat die Bearbeitung dieser Notiz übernommen.`}</p>` +
        (copy ? `<p>Deine ungespeicherten Änderungen wurden als <b>${esc(copy.slice(0, -3))}</b> gesichert.</p>` : ""),
      buttons: [{ label: "OK", value: true, cls: "primary" }],
    });
    loadTree();
  } finally { state.lostHandling = false; }
}

function renderLockBanner() {
  const f = state.foreign;
  els.lockBanner.hidden = !f;
  if (f) els.lockBanner.innerHTML = `✎ <b>${esc(f.user)}</b> (${esc(f.host)}) bearbeitet diese Notiz seit ${clock(f.since)} Uhr. ` +
    `Du siehst sie schreibgeschützt – Änderungen erscheinen automatisch.`;
}

function updateSaveState() {
  if (!state.current) return setSaveState("");
  if (state.foreign) return setSaveState("🔒 Gesperrt", "ro");
  if (state.dirty) return setSaveState("Ungespeichert …", "dirty");
  setSaveState(state.locked ? "Gespeichert · für andere gesperrt" : "Lesemodus");
}

async function heartbeat() {
  if (!state.locked || !state.current) return;
  try {
    const r = await api("POST", "/api/lock/heartbeat", { path: state.current.path });
    if (!r.ok) lockLost(r.lock);
  } catch {}
}

/* Wer nichts mehr tippt, gibt die Notiz nach einer Weile automatisch frei */
async function idleCheck() {
  if (!state.locked || state.view !== "edit") return;
  if (Date.now() - state.lastActivity < idleMinutes() * 60000) return;
  await save(); await releaseLock();
  state.view = "read"; await applyView(); loadTree();
  toast(`Bearbeitung nach ${idleMinutes()} min ohne Eingabe beendet – Notiz für andere freigegeben`, 8000);
}
["keydown", "mousedown", "wheel", "touchstart"].forEach((ev) =>
  document.addEventListener(ev, () => (state.lastActivity = Date.now()), { passive: true }));

/* Änderungen und Sperren anderer (Team, Sync, andere Programme) erkennen */
async function pollChanges() {
  if (!state.current || state.saving || document.hidden || state.lostHandling) return;
  try {
    const seq = state.saveCount, path = state.current.path;
    const r = await api("GET", "/api/status?path=" + encodeURIComponent(path));
    if (seq !== state.saveCount || path !== state.current?.path || state.saving) return;  // inzwischen selbst gespeichert
    if (r.mtime === null) { toast("Notiz wurde gelöscht oder verschoben"); state.locked = false; closeNote(); loadTree(); return; }
    if (state.locked && !r.mine && r.lock) return lockLost(r.lock);
    if (!state.locked) {
      const before = state.foreign;
      state.foreign = r.lock;
      if ((before?.user + before?.since) !== (r.lock?.user + r.lock?.since)) {
        renderLockBanner(); updateSaveState(); loadTree();
        if (before && !r.lock) toast("Die Notiz ist wieder frei – du kannst sie bearbeiten");
      }
    }
    if (!state.dirty && Math.abs(r.mtime - state.current.mtime) > 0.001) await reloadContent();
  } catch {}
}

async function reloadContent() {
  const seq = state.saveCount, path = state.current.path;
  const d = await api("GET", "/api/note?path=" + encodeURIComponent(path));
  // Während des Ladens getippt oder gespeichert? Dann nichts überschreiben.
  if (state.dirty || state.saving || seq !== state.saveCount || path !== state.current?.path) return;
  if (d.content === els.editor.value) { state.current.mtime = d.mtime; return; }
  const pos = els.editor.selectionStart, st = els.note.scrollTop;
  state.current.content = d.content; state.current.mtime = d.mtime;
  els.editor.value = d.content;
  renderTags(d.tags); renderBacklinks(d.backlinks); renderOutline();
  if (!state.locked) state.foreign = d.lock;
  if (state.view === "read") await renderPreview(); else autoGrow();
  els.note.scrollTop = st; els.editor.setSelectionRange(pos, pos);
  renderLockBanner(); updateSaveState();
  if (state.locked) toast("Notiz wurde extern geändert – neu geladen");
}

// Desktop-App: über ungespeicherte Änderungen informieren, damit sie vor dem Schließen speichern kann
{
  let dirty = !!state.dirty;
  Object.defineProperty(state, "dirty", {
    enumerable: true,
    get: () => dirty,
    set: (v) => {
      v = !!v;
      if (v === dirty) return;
      dirty = v;
      try { window.pywebview?.api?.set_dirty?.(v); } catch {}
    },
  });
}

// Wird von der Desktop-App vor dem Schließen des Fensters aufgerufen
window.mindtoolBeforeClose = async () => {
  try { if (state.dirty) await save(); } catch {}
  try { await releaseLock(); } catch {}
  return true;
};

window.addEventListener("beforeunload", () => {
  if (state.dirty && state.current && !state.foreign) {
    fetch("/api/note", { method: "PUT", keepalive: true,
      headers: { "Content-Type": "application/json", "X-Client": CLIENT, "X-User": encodeURIComponent(userName()) },
      body: JSON.stringify({ path: state.current.path, content: els.editor.value, base_mtime: state.current.mtime }) });
  }
  if (state.locked && state.current) {
    navigator.sendBeacon("/api/lock/release", JSON.stringify({ path: state.current.path, client: CLIENT }));
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) save(); else { loadTree(); pollChanges(); heartbeat(); }
});

/* ------------------------------------------------------- Einstellungen */
async function openSettings() {
  let a;
  try { a = await api("GET", "/api/admin"); } catch (err) { return toast(err.message, 4000); }
  state.admin = a;
  $("#set-user").value = localStorage.getItem("user") || "";
  $("#set-user").placeholder = state.host;
  $("#set-idle").value = idleMinutes();
  $("#set-vault-info").innerHTML =
    `<div class="path${a.vault_ok ? "" : " bad"}">${esc(a.vault)}</div>` +
    `<div class="muted">${a.vault_ok ? `${a.notes}${a.notes >= 1000 ? "+" : ""} Notizen` : "⚠ nicht erreichbar"} · festgelegt durch: ${esc(a.source)}</div>`;
  $("#set-vault").value = a.vault;
  $("#set-create").checked = false;
  $("#set-error").textContent = "";
  $("#set-vault-edit").hidden = !a.local;
  $("#set-remote").hidden = a.local;
  $("#set-recent").innerHTML = a.recent.length
    ? `<div class="muted">Zuletzt verwendet:</div>` + a.recent.map((r) => `<div class="recent" data-path="${esc(r)}">${esc(r)}</div>`).join("")
    : "";
  $("#browser").hidden = true;
  $("#settings").hidden = false;
  $("#set-user").focus();
}

async function browse(path) {
  try {
    const d = await api("GET", "/api/admin/browse" + (path ? "?path=" + encodeURIComponent(path) : ""));
    state.browsePath = d.path;
    $("#browser").hidden = false;
    $("#set-error").textContent = "";
    $("#br-roots").innerHTML = d.roots.map((r) => `<button class="chip-btn" data-path="${esc(r.path)}">${esc(r.label)}</button>`).join("");
    $("#br-path").innerHTML = `<b>${esc(d.path)}</b>` + (d.notes ? ` <span class="muted">· ${d.notes}${d.notes >= 200 ? "+" : ""} Notizen</span>` : "");
    $("#br-list").innerHTML = (d.parent ? `<div class="dir" data-path="${esc(d.parent)}">⬆ übergeordneter Ordner</div>` : "") +
      (d.dirs.map((x) => `<div class="dir" data-path="${esc(x.path)}">📁 ${esc(x.name)}</div>`).join("") || `<div class="muted">Keine Unterordner</div>`);
  } catch (err) { $("#set-error").textContent = err.message; }
}

async function saveSettings() {
  const user = $("#set-user").value.trim();
  user ? localStorage.setItem("user", user) : localStorage.removeItem("user");
  localStorage.setItem("idle", Math.max(1, Math.min(480, Math.round(+$("#set-idle").value) || 10)));
  const a = state.admin, v = $("#set-vault").value.trim();
  if (a?.local && v && v !== a.vault) {
    try {
      if (state.dirty) await save();
      await releaseLock();
      const r = await api("POST", "/api/admin/vault", { path: v, create: $("#set-create").checked });
      $("#settings").hidden = true;
      localStorage.removeItem("last");
      if (r.warning) await modal({ html: `<p>${esc(r.warning)}</p>`, buttons: [{ label: "OK", value: true, cls: "primary" }] });
      history.replaceState(null, "", "#");
      location.reload();
      return;
    } catch (err) { $("#set-error").textContent = err.message; return; }
  }
  $("#settings").hidden = true;
  toast("Einstellungen gespeichert");
}

$("#set-browse").onclick = () => browse($("#set-vault").value.trim());
$("#br-roots").addEventListener("click", (e) => { const b = e.target.closest("[data-path]"); if (b) browse(b.dataset.path); });
$("#br-list").addEventListener("click", (e) => { const b = e.target.closest("[data-path]"); if (b) browse(b.dataset.path); });
$("#br-use").onclick = () => { $("#set-vault").value = state.browsePath; $("#browser").hidden = true; };
$("#set-recent").addEventListener("click", (e) => { const r = e.target.closest(".recent"); if (r) $("#set-vault").value = r.dataset.path; });
$("#settings-save").onclick = saveSettings;
$("#settings-cancel").onclick = $("#settings-close").onclick = () => ($("#settings").hidden = true);
$("#settings").addEventListener("mousedown", (e) => { if (e.target.id === "settings") $("#settings").hidden = true; });
$("#vault-info").onclick = openSettings;

/* ------------------------------------------- Werkzeugleiste & Einfügen */
const ta = els.editor;
const BROWSER_EXT = new Set(["pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "txt", "mp4", "mov", "mp3", "wav", "m4a"]);

/* Text einfügen, sodass ⌘/Strg+Z (Rückgängig) weiter funktioniert */
function insertText(text, start = ta.selectionStart, end = ta.selectionEnd) {
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(start, end);
  let ok = false;
  try { ok = document.execCommand("insertText", false, text); } catch {}
  if (!ok) { ta.setRangeText(text, start, end, "end"); ta.dispatchEvent(new Event("input")); }
}

function wrap(before, after = before, placeholder = "Text") {
  const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
  if (v.slice(s - before.length, s) === before && v.slice(e, e + after.length) === after) {  // wieder entfernen
    insertText(v.slice(s, e), s - before.length, e + after.length);
    ta.setSelectionRange(s - before.length, e - before.length);
    return;
  }
  const sel = v.slice(s, e) || placeholder;
  insertText(before + sel + after, s, e);
  ta.setSelectionRange(s + before.length, s + before.length + sel.length);
}

function mapLines(fn) {
  const v = ta.value, s = ta.selectionStart, e = ta.selectionEnd;
  const ls = v.lastIndexOf("\n", s - 1) + 1;
  let le = v.indexOf("\n", e > s && v[e - 1] === "\n" ? e - 1 : e);
  if (le < 0) le = v.length;
  const lines = v.slice(ls, le).split("\n");
  const out = fn(lines).join("\n");
  insertText(out, ls, le);
  if (lines.length === 1) ta.setSelectionRange(ls + out.length, ls + out.length);
  else ta.setSelectionRange(ls, ls + out.length);
}

const LIST_RE = /^(\s*)(?:[-*+] \[[ xX]\] |[-*+] |\d+[.)] )/;
function toggleList(kind) {
  const test = { ul: /^\s*[-*+] (?!\[[ xX]\] )/, ol: /^\s*\d+[.)] /, task: /^\s*[-*+] \[[ xX]\] /, quote: /^\s*> ?/ }[kind];
  mapLines((lines) => {
    const filled = lines.filter((l) => l.trim());
    const all = filled.length > 0 && filled.every((l) => test.test(l));
    let n = 0;
    return lines.map((l) => {
      if (!l.trim() && lines.length > 1) return l;
      if (all) return l.replace(kind === "quote" ? /^(\s*)> ?/ : LIST_RE, "$1");
      const base = kind === "quote" ? l : l.replace(LIST_RE, "$1");
      const ind = base.match(/^\s*/)[0];
      const prefix = { ul: "- ", ol: `${++n}. `, task: "- [ ] ", quote: "> " }[kind];
      return ind + prefix + base.slice(ind.length);
    });
  });
}

function cycleHeading() {
  mapLines((lines) => lines.map((l, i) => {
    if (i) return l;
    const m = l.match(/^(#{1,6}) /), lvl = m ? m[1].length : 0, next = lvl >= 3 ? 0 : lvl + 1;
    const body = l.replace(/^#{1,6} /, "");
    return next ? "#".repeat(next) + " " + body : body;
  }));
}

/* Block (Codeblock, Tabelle, Bild …) auf eigene Zeilen setzen */
function insertBlock(text, caret = null, selectLen = 0) {
  const s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
  const before = s > 0 && v[s - 1] !== "\n" ? "\n" : "";
  const after = e >= v.length || v[e] !== "\n" ? "\n" : "";
  insertText(before + text + after, s, e);
  // ohne Vorgabe: Cursor an den Anfang der Zeile nach dem Block
  const pos = s + before.length + (caret ?? text.length + 1);
  ta.setSelectionRange(pos, pos + selectLen);
}

function codeBlock(lang) {
  const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  const open = "```" + lang + "\n";
  insertBlock(open + sel + "\n```", open.length + sel.length);
}

function mdDest(url) { return /[\s()<>]/.test(url) ? `<${url}>` : url; }

async function webLink() {
  const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e);
  const url = await modal({ html: "<p>Internetadresse:</p>", input: /^https?:\/\//.test(sel) ? sel : "https://",
    buttons: [{ label: "Abbrechen" }, { label: "Einfügen", value: true, cls: "primary" }] });
  if (!url || url === "https://") return;
  const label = sel && sel !== url ? sel : url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  insertText(`[${label}](${mdDest(url.trim())})`, s, e);
}

function wikiLink() {
  const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e);
  insertText(`[[${sel}]]`, s, e);
  const pos = s + 2 + sel.length;
  ta.setSelectionRange(pos, pos);
  if (!sel) updateSuggest();
}

/* Dateien hochladen (Bilder, Screenshots, Dokumente) → Ordner "Anhänge" */
async function uploadFiles(files, { screenshot = false } = {}) {
  if (!state.current || !files.length) return;
  if (!(await ensureEditing())) return;
  const s = ta.selectionStart, e = ta.selectionEnd;
  toast(files.length > 1 ? `${files.length} Dateien werden hochgeladen …` : "Wird hochgeladen …", 15000);
  const parts = [];
  for (const f of files) {
    const fd = new FormData();
    fd.append("file", f, f.name || "image.png");
    fd.append("note", state.current.path);
    if (screenshot) fd.append("screenshot", "1");
    try {
      const res = await fetch("/api/upload", { method: "POST", body: fd, headers: { "X-Client": CLIENT, "X-User": encodeURIComponent(userName()) } });
      const d = await res.json().catch(() => ({ error: res.status === 413 ? "Datei ist zu groß (max. 100 MB)" : res.statusText }));
      if (!res.ok) { toast(d.error || "Hochladen fehlgeschlagen", 5000); continue; }
      parts.push(d.markdown);
    } catch (err) { toast("Hochladen fehlgeschlagen: " + err.message, 5000); }
  }
  if (!parts.length) return;
  ta.setSelectionRange(s, e);
  insertBlock(parts.join("\n"));
  toast(parts.length > 1 ? `${parts.length} Dateien eingefügt` : "Eingefügt", 1500);
}

const SHOT_HINT = "Keine Bilddaten in der Zwischenablage. Screenshot in die Zwischenablage: " +
  (isMac ? "⌘ + ⇧ + ⌃ + 4" : "Windows + ⇧ + S") + " – danach hier klicken oder ⌘/Strg+V im Text drücken.";
async function pasteScreenshot() {
  if (!navigator.clipboard?.read) return toast("Der Browser erlaubt hier keinen Zugriff auf die Zwischenablage – drücke stattdessen ⌘/Strg+V im Text.", 7000);
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (type) {
        const blob = await item.getType(type);
        return uploadFiles([new File([blob], "image." + type.split("/")[1].replace("jpeg", "jpg"), { type })], { screenshot: true });
      }
    }
    toast(SHOT_HINT, 8000);
  } catch { toast(SHOT_HINT, 8000); }
}

/* Dialog "Datei verlinken" */
function fmtSize(b) { return b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`; }
async function openFileDialog() {
  if (!(await ensureEditing())) return;
  state.fdSel = { s: ta.selectionStart, e: ta.selectionEnd };
  $("#fd-path").value = ""; $("#fd-filter").value = ""; $("#fd-list").innerHTML = `<div class="muted">Lade …</div>`;
  $("#filedlg").hidden = false;
  $("#fd-filter").focus();
  try { state.files = await api("GET", "/api/files?note=" + encodeURIComponent(state.current.path)); }
  catch (err) { state.files = []; toast(err.message, 4000); }
  drawFiles();
}
function drawFiles() {
  const q = $("#fd-filter").value.toLowerCase();
  const list = state.files.filter((f) => f.path.toLowerCase().includes(q)).slice(0, 300);
  $("#fd-list").innerHTML = list.map((f) =>
    `<div class="fd-item" data-i="${state.files.indexOf(f)}"><span>${f.image ? "🖼" : f.note ? "📝" : "📄"} ${esc(f.path)}</span>` +
    `<span class="muted">${f.note ? "Notiz" : fmtSize(f.size)}</span></div>`).join("")
    || `<div class="muted">Keine Dateien gefunden.</div>`;
}
function closeFileDialog(restore = true) {
  $("#filedlg").hidden = true;
  if (restore && state.fdSel) ta.setSelectionRange(state.fdSel.s, state.fdSel.e);
}
function pathToLink(p) {
  p = p.trim().replace(/^["']|["']$/g, "");
  if (/^(https?|mailto|ftp):/i.test(p)) return { url: p, label: p.replace(/^https?:\/\//, "").replace(/\/$/, "") };
  let url;
  if (/^file:/i.test(p)) url = p;
  else if (/^\\\\/.test(p)) url = encodeURI("file:" + p.replace(/\\/g, "/"));            // \\NAS\Freigabe\…
  else if (/^[a-zA-Z]:[\\/]/.test(p)) url = encodeURI("file:///" + p.replace(/\\/g, "/")); // C:\…
  else if (p.startsWith("/")) url = encodeURI("file://" + p);                               // /Volumes/…
  else return null;
  const label = decodeURIComponent(url.split("/").filter(Boolean).pop() || p);
  return { url, label };
}

$("#fd-filter").addEventListener("input", drawFiles);
$("#fd-list").addEventListener("click", (e) => {
  const it = e.target.closest(".fd-item"); if (!it) return;
  const f = state.files[+it.dataset.i];
  closeFileDialog();
  f.image ? insertBlock(f.markdown) : insertText(f.markdown);
});
$("#fd-upload").onclick = () => $("#fd-input").click();
$("#fd-input").onchange = (e) => { const files = [...e.target.files]; e.target.value = ""; closeFileDialog(); uploadFiles(files); };
$("#fd-insert").onclick = () => {
  const v = $("#fd-path").value.trim(); if (!v) return;
  const l = pathToLink(v);
  if (!l) return toast("Bitte eine Internetadresse (https://…) oder einen vollständigen Pfad (/Volumes/…, \\\\NAS\\…, C:\\…) angeben", 6000);
  closeFileDialog();
  const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e);
  insertText(`[${sel || l.label}](${l.url})`, s, e);
};
$("#fd-path").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("#fd-insert").click(); } });
$("#filedlg").addEventListener("mousedown", (e) => { if (e.target.id === "filedlg") closeFileDialog(); });
$("#fd-close").onclick = () => closeFileDialog();
$("#img-input").onchange = (e) => { const files = [...e.target.files]; e.target.value = ""; uploadFiles(files); };

/* Bilder/Dateien per Einfügen oder Ziehen direkt in den Text */
ta.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  uploadFiles(files, { screenshot: files.every((f) => f.type.startsWith("image/") && /^image\.\w+$/i.test(f.name)) });
});
ta.addEventListener("dragover", (e) => {
  const t = e.dataTransfer.types;
  if (t.includes("Files") || t.includes("text/mindtool")) { e.preventDefault(); ta.classList.add("dropping"); }
});
ta.addEventListener("dragleave", () => ta.classList.remove("dropping"));
ta.addEventListener("drop", (e) => {
  ta.classList.remove("dropping");
  const note = e.dataTransfer.getData("text/mindtool");
  if (note) { e.preventDefault(); insertText(`[[${note.split("/").pop().replace(/\.md$/i, "")}]]`); return; }
  const files = [...e.dataTransfer.files];
  if (files.length) { e.preventDefault(); uploadFiles(files); }
});

/* Verlinkte Dateien öffnen */
async function openLocal(body) {
  try {
    const r = await api("POST", "/api/open", body);
    if (r.revealed) toast("Im Finder/Explorer angezeigt – dieser Dateityp wird aus Sicherheitsgründen nicht direkt geöffnet.", 6000);
  } catch (err) {
    toast(err.status === 403 ? "Datei-Links lassen sich nur an dem Rechner öffnen, auf dem Mind-Tool läuft." : err.message, 6000);
  }
}

async function ensureEditing() {
  if (!state.current) return false;
  if (state.view === "edit" && state.locked) return true;
  if (!(await startEditing())) return false;
  state.mode = "edit"; localStorage.setItem("mode", "edit");
  await applyView(); loadTree();
  return true;
}

const CODE_LANGS = [["Ohne Sprache", ""], ["Python", "python"], ["JavaScript", "javascript"], ["TypeScript", "typescript"],
  ["HTML", "html"], ["CSS", "css"], ["JSON", "json"], ["YAML", "yaml"], ["SQL", "sql"], ["Bash / Shell", "bash"],
  ["PowerShell", "powershell"], ["Java", "java"], ["C#", "csharp"], ["C / C++", "cpp"], ["PHP", "php"], ["Markdown", "markdown"]];

const fmt = {
  heading: cycleHeading,
  bold: () => wrap("**"), italic: () => wrap("*"), strike: () => wrap("~~"),
  ul: () => toggleList("ul"), ol: () => toggleList("ol"), task: () => toggleList("task"), quote: () => toggleList("quote"),
  code: () => wrap("`", "`", "code"),
  codeblock: (btn, e) => menuAt(btn, e, CODE_LANGS.map(([label, id]) => [label, () => codeBlock(id)])),
  table: () => insertBlock("| Spalte 1 | Spalte 2 | Spalte 3 |\n| --- | --- | --- |\n|  |  |  |\n", 2, 8),
  hr: () => insertBlock("\n---\n"),
  wikilink: wikiLink, weblink: webLink, file: openFileDialog,
  image: () => $("#img-input").click(),
  screenshot: pasteScreenshot,
};

function menuAt(btn, e, items) {
  showMenu(e, items);
  const r = btn.getBoundingClientRect(), m = $("#menu");
  m.style.left = Math.min(r.left, innerWidth - m.offsetWidth - 8) + "px";
  m.style.top = r.bottom + 4 + "px";
}

$("#formatbar").addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); }); // Auswahl im Text behalten
$("#formatbar").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-fmt]"); if (!btn) return;
  const name = btn.dataset.fmt;
  if (name === "file" || name === "image" || name === "screenshot") return fmt[name](btn, e);
  if (name === "codeblock") e.stopPropagation();
  if (!(await ensureEditing())) return;
  fmt[name](btn, e);
});

/* Codeblöcke in der Leseansicht: Knopf zum Kopieren */
function addCopyButtons() {
  $$("pre", els.preview).forEach((pre) => {
    const b = document.createElement("button");
    b.className = "copy"; b.textContent = "Kopieren";
    b.onclick = async (ev) => {
      ev.stopPropagation();
      const text = (pre.querySelector("code") || pre).innerText.replace(/\n$/, "");
      try { await navigator.clipboard.writeText(text); }
      catch { const t = document.createElement("textarea"); t.value = text; document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove(); }
      b.textContent = "Kopiert ✓"; setTimeout(() => (b.textContent = "Kopieren"), 1500);
    };
    pre.appendChild(b);
  });
}

/* ---------------------------------------------------------------- Start */
(async function init() {
  const theme = localStorage.getItem("theme") || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  if (theme === "light") document.documentElement.classList.add("light");
  if (localStorage.getItem("mono")) els.editor.classList.add("mono");
  const info = await api("GET", "/api/info");
  state.host = info.host;
  state.local = info.local;
  $("#vault-info").textContent = `Vault: ${info.vault}`;
  $("#vault-info").title = "Ablageort – klicken für Einstellungen";
  if (!info.vault_ok) {
    els.empty.innerHTML = `<h2>Ablageort nicht erreichbar</h2><p class="muted">${esc(info.vault)}</p>
      <p>Ist das Netzlaufwerk verbunden? <a href="#" onclick="location.reload()">Erneut versuchen</a> ·
      <a href="#" data-cmd="settings">Ablageort ändern</a></p>`;
    if (info.local) openSettings();
    return;
  }
  await loadTree();
  state.tags = await api("GET", "/api/tags");
  const fromHash = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  const start = [fromHash, localStorage.getItem("last")].find((p) => p && state.notes.some((n) => n.path === p))
    || state.notes.find((n) => n.title === "Willkommen")?.path || state.notes[0]?.path;
  if (start) await openNote(start);
  setInterval(pollChanges, 4000);
  setInterval(heartbeat, 30000);
  setInterval(idleCheck, 15000);
  setInterval(async () => { if (!document.hidden) { await loadTree(); state.tags = await api("GET", "/api/tags"); } }, 10000);
})();
