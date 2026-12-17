const statusEl = document.querySelector("#status");
const summaryEl = document.querySelector("#summary");
const noteListEl = document.querySelector("#note-list");
const searchEl = document.querySelector("#search");
const titleEl = document.querySelector("#note-title");
const bodyEl = document.querySelector("#note-body");
const previewEl = document.querySelector("#note-preview");
const editorBodyEl = document.querySelector("#editor-body");
const metaEl = document.querySelector("#meta");
const agentLogEl = document.querySelector("#agent-log");
const vaultPickerEl = document.querySelector("#vault-picker");
const imagePickerEl = document.querySelector("#image-picker");

const MAX_IMPORT_FILES = 500;
// 宿主侧硬配额（超出会让 storage.set / context.publish 直接 reject）：
// 单条 KV 条目 64 KiB，Agent context 快照 64 KiB。整个笔记库存在 "vault"
// 这一个键里，所以 64 KiB 是全部笔记的总额度，不是单篇额度。
const HOST_KV_ITEM_BYTES = 64 * 1024;
const HOST_CONTEXT_BYTES = 64 * 1024;
// 留出 version/theme/lastImport 等元数据与 JSON 结构开销的余量。
const VAULT_BUDGET_BYTES = HOST_KV_ITEM_BYTES - 4 * 1024;
const MAX_NOTE_BYTES = 32 * 1024;
// 快照里当前笔记的正文上限。快照是给 Agent 读的摘要，不是数据通道：
// 正文全量发布既会撑爆 64 KiB 配额，也会把整篇笔记灌进模型上下文。
const SNAPSHOT_BODY_MAX_CHARS = 4_000;
// 图片走宿主 blob 存储，字节不进 vault：正文里只留一段 `![](__blob/<id>)`。
// 这两个数字必须跟宿主 `MAX_BLOB_ITEM_BYTES` / `MAX_BLOB_PLUGIN_BYTES` 对齐，
// 早点拦下来才能给出人话错误，而不是宿主那句干巴巴的 QuotaExceeded。
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const BLOB_REF_RE = /__blob\/([0-9a-f]{32})/g;
const VIEW_MODES = new Set(["edit", "split", "preview"]);
const THEME_DARK = "dark";
const THEME_LIGHT = "light";
const THEMES = new Set([THEME_DARK, THEME_LIGHT]);
const BLOCKED_TAGS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "form",
  "svg",
  "math",
]);

/** @type {{ version: number, viewMode: "edit"|"split"|"preview", activeId: string|null, notes: Array<{id:string,title:string,body:string,updated_at:string,sourcePath?:string|null}>, lastImport?: {at:string,added:number,skipped:number,vaultHint:string}|null }} */
let state = {
  version: 1,
  viewMode: "split",
  activeId: null,
  notes: [],
  lastImport: null,
};

let saveTimer = 0;
let previewTimer = 0;
let searchQuery = "";
let importing = false;

if (window.marked?.setOptions) {
  window.marked.setOptions({
    gfm: true,
    breaks: true,
  });
}

function nowIso() {
  return new Date().toISOString();
}

/**
 * 应用 Bridge 下发的插件私有词条。词条只来自本插件包内 `payload/i18n/*.json`，
 * 缺 key 时保留 HTML 里的静态兜底文案，绝不去问宿主要词。
 */
function applyI18n() {
  const t = window.stabledgePlugin?.i18n?.t;
  if (typeof t !== "function") return;
  const attributes = [
    ["data-i18n-text", (el, value) => (el.textContent = value)],
    ["data-i18n-title", (el, value) => el.setAttribute("title", value)],
    ["data-i18n-placeholder", (el, value) => el.setAttribute("placeholder", value)],
    ["data-i18n-aria-label", (el, value) => el.setAttribute("aria-label", value)],
  ];
  for (const [attribute, apply] of attributes) {
    for (const el of document.querySelectorAll(`[${attribute}]`)) {
      const key = el.getAttribute(attribute);
      const value = t(key, "");
      if (value) apply(el, value);
    }
  }
}

function previewOf(body) {
  return String(body ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/** 宿主按 JSON 的 UTF-8 字节计费，CJK 一个字符占 3 字节，不能用 .length 估。 */
function byteLength(value) {
  return new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)).length;
}

function vaultRecord() {
  return {
    version: state.version,
    viewMode: state.viewMode,
    activeId: state.activeId,
    notes: state.notes,
    lastImport: state.lastImport,
  };
}

function formatKib(bytes) {
  return `${Math.ceil(bytes / 1024)} KiB`;
}

function sortedNotes() {
  return [...state.notes].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

function filteredNotes() {
  const q = searchQuery.trim().toLowerCase();
  const notes = sortedNotes();
  if (!q) return notes;
  return notes.filter(
    (note) =>
      note.title.toLowerCase().includes(q) ||
      note.body.toLowerCase().includes(q) ||
      String(note.sourcePath ?? "")
        .toLowerCase()
        .includes(q),
  );
}

function activeNote() {
  return state.notes.find((note) => note.id === state.activeId) ?? null;
}

/**
 * 明暗只认 html[data-theme]：宿主 SDK 负责设置并跟随应用主题；◐ 按钮和 theme_set
 * 只是临时覆盖，不落盘，宿主下一次 theme_changed 会把它改回应用主题。
 */
function currentTheme() {
  return document.documentElement.dataset.theme === THEME_LIGHT ? THEME_LIGHT : THEME_DARK;
}

function setTheme(theme) {
  if (!THEMES.has(theme)) return;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

function normalizeViewMode(value) {
  return VIEW_MODES.has(value) ? value : "split";
}

function applyViewMode() {
  const mode = normalizeViewMode(state.viewMode);
  state.viewMode = mode;
  editorBodyEl.dataset.mode = mode;
  for (const btn of document.querySelectorAll(".mode-btn")) {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  }
}

/** 去掉危险标签与事件属性，避免预览 XSS。 */
function sanitizeHtml(html) {
  const template = document.createElement("template");
  template.innerHTML = String(html ?? "");
  const walk = (root) => {
    for (const node of [...root.childNodes]) {
      if (node.nodeType !== 1) continue;
      const el = /** @type {Element} */ (node);
      const tag = el.tagName.toLowerCase();
      if (BLOCKED_TAGS.has(tag)) {
        el.remove();
        continue;
      }
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        const value = attr.value.trim();
        if (name.startsWith("on") || name === "srcdoc") {
          el.removeAttribute(attr.name);
          continue;
        }
        if (
          (name === "href" || name === "src" || name === "xlink:href") &&
          /^javascript:/i.test(value)
        ) {
          el.removeAttribute(attr.name);
        }
      }
      if (tag === "a") {
        el.setAttribute("rel", "noopener noreferrer");
        el.setAttribute("target", "_blank");
      }
      walk(el);
    }
  };
  walk(template.content);
  return template.innerHTML;
}

function renderMarkdown(source) {
  const text = String(source ?? "");
  if (!text.trim()) {
    previewEl.innerHTML = "";
    return;
  }
  try {
    const html = window.marked?.parse
      ? window.marked.parse(text, { async: false })
      : `<pre>${text.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch])}</pre>`;
    previewEl.innerHTML = sanitizeHtml(html);
  } catch (error) {
    previewEl.textContent = `渲染失败：${error instanceof Error ? error.message : String(error)}`;
  }
}

function schedulePreview() {
  window.clearTimeout(previewTimer);
  previewTimer = window.setTimeout(() => {
    renderMarkdown(bodyEl.value);
  }, 80);
}

function normalizeNote(input) {
  return {
    id: typeof input.id === "string" ? input.id : crypto.randomUUID(),
    title:
      String(input.title ?? "未命名笔记")
        .trim()
        .slice(0, 120) || "未命名笔记",
    body: String(input.body ?? ""),
    updated_at: typeof input.updated_at === "string" ? input.updated_at : nowIso(),
    sourcePath:
      typeof input.sourcePath === "string" && input.sourcePath.trim()
        ? input.sourcePath.trim().replaceAll("\\", "/")
        : null,
  };
}

function renderList() {
  const notes = filteredNotes();
  noteListEl.replaceChildren();
  if (notes.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-list";
    empty.textContent = searchQuery ? "无匹配笔记" : "还没有笔记。可新建，或导入 Obsidian 库";
    noteListEl.append(empty);
  } else {
    for (const note of notes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `note-item${note.id === state.activeId ? " active" : ""}`;
      const title = document.createElement("div");
      title.className = "note-item-title";
      title.textContent = note.title || "无标题";
      const preview = document.createElement("div");
      preview.className = "note-item-preview";
      preview.textContent = note.sourcePath || previewOf(note.body) || "空笔记";
      btn.append(title, preview);
      btn.addEventListener("click", () => {
        void selectNote(note.id);
      });
      noteListEl.append(btn);
    }
  }
  const importHint = state.lastImport ? ` · 上次导入 +${state.lastImport.added}` : "";
  summaryEl.textContent = `${state.notes.length} 篇笔记${importHint}`;
}

function renderEditor() {
  const note = activeNote();
  titleEl.disabled = !note;
  bodyEl.disabled = !note;
  document.querySelector("#delete-note").disabled = !note;
  document.querySelector("#save-note").disabled = !note;
  if (!note) {
    titleEl.value = "";
    bodyEl.value = "";
    previewEl.innerHTML = "";
    metaEl.textContent = "";
    return;
  }
  titleEl.value = note.title;
  bodyEl.value = note.body;
  renderMarkdown(note.body);
  const source = note.sourcePath ? ` · ${note.sourcePath}` : "";
  metaEl.textContent = `更新于 ${note.updated_at.slice(0, 19).replace("T", " ")}${source}`;
}

function render() {
  applyViewMode();
  renderList();
  renderEditor();
}

function snapshotNotes() {
  return sortedNotes().map((note) => ({
    id: note.id,
    title: note.title,
    preview: previewOf(note.body),
    updated_at: note.updated_at,
    body_chars: note.body.length,
    source_path: note.sourcePath,
  }));
}

function snapshotActiveNote() {
  const note = activeNote();
  if (!note) return null;
  const body = String(note.body ?? "");
  const truncated = body.length > SNAPSHOT_BODY_MAX_CHARS;
  return {
    id: note.id,
    title: note.title,
    body: truncated ? body.slice(0, SNAPSHOT_BODY_MAX_CHARS) : body,
    body_chars: body.length,
    body_truncated: truncated,
    updated_at: note.updated_at,
    source_path: note.sourcePath,
  };
}

/**
 * 构造保证能落进宿主 64 KiB 配额的快照。
 *
 * 超额时逐级降级而不是让 publish 抛错：快照发不出去意味着 Agent 看到的是
 * 上一个版本，宿主会把动作判成「未生效」，用户侧则表现为插件像卡住一样。
 */
function buildSnapshot() {
  const base = {
    version: state.version,
    kind: "obsidian-notes",
    theme: currentTheme(),
    view_mode: state.viewMode,
    active_id: state.activeId,
    note_count: state.notes.length,
    last_import: state.lastImport,
    available_actions: {
      note_create: { payload: { title: "string?", body: "string?" } },
      note_select: { payload: { id: "note id" } },
      note_update: { payload: { id: "note id", title: "string?", body: "string?" } },
      note_delete: { payload: { id: "note id" } },
      theme_set: {
        payload: { theme: "light|dark" },
        note: "临时覆盖，应用切换主题后恢复跟随",
      },
    },
  };
  const budget = HOST_CONTEXT_BYTES - 2 * 1024;
  const listed = snapshotNotes();
  const active = snapshotActiveNote();

  let snapshot = { ...base, notes: listed, active_note: active };
  if (byteLength(snapshot) <= budget) return snapshot;

  // 先砍列表：当前笔记比「还有哪些笔记」重要。
  let kept = listed.length;
  while (kept > 0 && byteLength(snapshot) > budget) {
    kept = Math.floor(kept / 2);
    snapshot = {
      ...base,
      notes: listed.slice(0, kept),
      notes_omitted: listed.length - kept,
      active_note: active,
    };
  }
  // 列表砍空还超，说明是当前笔记正文太大，再压正文。
  let bodyLimit = SNAPSHOT_BODY_MAX_CHARS;
  while (active && bodyLimit > 200 && byteLength(snapshot) > budget) {
    bodyLimit = Math.floor(bodyLimit / 2);
    snapshot.active_note = {
      ...active,
      body: String(active.body).slice(0, bodyLimit),
      body_truncated: true,
    };
  }
  return snapshot;
}

async function publish() {
  await window.stabledgePlugin.context.publish(buildSnapshot());
}

async function persist(options = { bump: true }) {
  if (options.bump) state.version += 1;
  const vault = vaultRecord();
  try {
    const used = byteLength(vault);
    if (used > VAULT_BUDGET_BYTES) {
      // 自己先拦一道，错误信息才能说清是「整库超预算」而不是宿主那句干巴巴的
      // QuotaExceeded。整库共用一条 KV 条目，所以这是全部笔记的总额度。
      throw new Error(
        `笔记库已达 ${formatKib(used)}，超出宿主单条存储上限 ${formatKib(VAULT_BUDGET_BYTES)}。` +
          "请先删除或精简笔记；图片等二进制内容不能内联进正文。",
      );
    }
    await window.stabledgePlugin.storage.set("vault", vault);
    await publish();
  } catch (error) {
    // 失败时也要把界面收拾干净：以前这里一抛错，setDirty(false) 与 render()
    // 都被跳过，界面永远停在「未保存」，快照也停在旧版本却毫无提示。
    statusEl.textContent = `保存失败：${error instanceof Error ? error.message : String(error)}`;
    render();
    throw error;
  }
  await window.stabledgePlugin.ui.setDirty(false);
  render();
}

/**
 * 把「改内存 → 落盘 → 发布快照」做成一个可回滚的整体；`mutate` 必须在
 * 快照之后执行，所以只能由本函数调用，不能由调用方先改再进来。
 *
 * 没有回滚的话，一次超预算的写入会让内存里留着写不进去的数据，之后每次
 * 自动保存都继续失败，界面与已落盘内容长期不一致。
 */
async function commit(mutate, options = { bump: true }) {
  const before = {
    notes: state.notes.map((note) => ({ ...note })),
    activeId: state.activeId,
    version: state.version,
    lastImport: state.lastImport,
  };
  try {
    mutate();
    await persist(options);
  } catch (error) {
    state.notes = before.notes;
    state.activeId = before.activeId;
    state.version = before.version;
    state.lastImport = before.lastImport;
    render();
    throw error;
  }
}

/** 正文里引用到的 blob id 集合。用于删笔记时判断哪些图已经没人用了。 */
function blobRefsIn(text) {
  const found = new Set();
  for (const match of String(text ?? "").matchAll(BLOB_REF_RE)) found.add(match[1]);
  return found;
}

function blobRefsInVault(notes) {
  const found = new Set();
  for (const note of notes) for (const id of blobRefsIn(note.body)) found.add(id);
  return found;
}

/**
 * 删掉不再被任何笔记引用的图片。best-effort：删不掉只是留个占空间的孤儿，
 * 不该把「删除笔记」这件已经落盘成功的事回滚掉。
 */
async function dropOrphanBlobs(candidates) {
  const stillUsed = blobRefsInVault(state.notes);
  for (const blobId of candidates) {
    if (stillUsed.has(blobId)) continue;
    try {
      await window.stabledgePlugin.storage.blob.delete(blobId);
    } catch {
      /* 孤儿会随插件卸载一并清理 */
    }
  }
}

/** 在光标处插入文本，并把光标移到插入内容之后。 */
function insertAtCursor(textarea, snippet) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  textarea.value = `${textarea.value.slice(0, start)}${snippet}${textarea.value.slice(end)}`;
  const caret = start + snippet.length;
  textarea.setSelectionRange(caret, caret);
}

/**
 * 把图片存进宿主 blob 区，并在正文光标处插入 Markdown 引用。
 *
 * 字节只在 iframe → 宿主这一跳里走分片上传，之后正文里只留 32 位 id，
 * 所以图片不占 vault 的 64 KiB 额度，也不会进 Agent 快照。
 */
async function attachImage(file) {
  if (!activeNote()) {
    statusEl.textContent = "请先选中一篇笔记再插入图片";
    return;
  }
  if (!file || !file.type.startsWith("image/")) {
    statusEl.textContent = "只能插入图片文件";
    return;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    statusEl.textContent = `图片 ${formatKib(file.size)} 超出单张上限 ${formatKib(MAX_IMAGE_BYTES)}`;
    return;
  }
  statusEl.textContent = `正在上传 ${file.name || "图片"}…`;
  let stored;
  try {
    stored = await window.stabledgePlugin.storage.blob.put(file);
  } catch (error) {
    statusEl.textContent = `图片上传失败：${error instanceof Error ? error.message : String(error)}`;
    return;
  }
  const alt = (file.name || "image").replace(/[[\]()]/g, "");
  insertAtCursor(bodyEl, `\n![${alt}](${stored.src})\n`);
  try {
    await updateActiveFromInputs();
    await persist();
    statusEl.textContent = `已插入 ${alt}`;
  } catch {
    // 正文没能落盘，刚上传的图就成了孤儿，立刻收回，别白占配额。
    await dropOrphanBlobs([stored.blob_id]);
  }
}

function schedulePersist() {
  void window.stabledgePlugin.ui.setDirty(true);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    // 不能用裸 void：persist 现在会抛错，未捕获的 rejection 会被 SDK 的
    // unhandledrejection 钩子当成插件崩溃上报。
    persist().then(
      () => {
        statusEl.textContent = "已自动保存";
      },
      () => {},
    );
  }, 450);
}

async function selectNote(id) {
  if (!state.notes.some((note) => note.id === id)) return;
  state.activeId = id;
  await persist({ bump: true });
}

async function createNote(title = "未命名笔记", body = "", sourcePath = null) {
  const note = normalizeNote({
    title,
    body,
    sourcePath,
    updated_at: nowIso(),
  });
  await commit(() => {
    state.notes.unshift(note);
    state.activeId = note.id;
  });
  statusEl.textContent = "已新建笔记";
  return note;
}

async function updateActiveFromInputs() {
  const note = activeNote();
  if (!note) return;
  note.title = titleEl.value.trim().slice(0, 120) || "未命名笔记";
  note.body = bodyEl.value;
  note.updated_at = nowIso();
}

/** 是否应跳过 vault 内路径（配置目录、隐藏系统目录等）。 */
function shouldSkipVaultPath(relativePath) {
  const parts = relativePath.replaceAll("\\", "/").split("/").filter(Boolean);
  if (parts.some((part) => part === ".obsidian" || part === ".trash" || part === ".git")) {
    return true;
  }
  return false;
}

function titleFromVaultPath(relativePath) {
  const normalized = relativePath.replaceAll("\\", "/");
  const withoutExt = normalized.replace(/\.md$/i, "");
  return withoutExt.slice(0, 120) || "未命名笔记";
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsText(file);
  });
}

/**
 * 从用户选择的 Obsidian vault 文件夹导入 Markdown。
 * 通过浏览器目录选择器，不申请 Host fs.source.read。
 */
async function importObsidianVault(fileList) {
  if (importing) return;
  const files = Array.from(fileList ?? []);
  if (files.length === 0) return;

  importing = true;
  statusEl.textContent = "正在导入 Obsidian 库…";
  document.querySelector("#import-vault").disabled = true;

  try {
    const mdFiles = files
      .filter((file) => /\.md$/i.test(file.name))
      .filter((file) => {
        const rel = file.webkitRelativePath || file.name;
        return !shouldSkipVaultPath(rel);
      })
      .slice(0, MAX_IMPORT_FILES);

    const existingPaths = new Set(
      state.notes.map((note) => note.sourcePath).filter((value) => typeof value === "string"),
    );

    let added = 0;
    let skipped = 0;
    let skippedForSpace = 0;
    let vaultHint = "";
    const imported = [];
    // 整库共用一条 64 KiB 的 KV 条目，边导边算余量：不然一个真实 vault
    // 会在最后 persist 时整批失败，用户什么都拿不到。
    let usedBytes = byteLength(vaultRecord());

    for (const file of mdFiles) {
      const rel = (file.webkitRelativePath || file.name).replaceAll("\\", "/");
      if (!vaultHint) {
        const root = rel.split("/")[0] || "vault";
        vaultHint = root;
      }
      if (existingPaths.has(rel)) {
        skipped += 1;
        continue;
      }
      if (file.size > MAX_NOTE_BYTES) {
        skipped += 1;
        continue;
      }
      const body = await readFileAsText(file);
      const note = normalizeNote({
        title: titleFromVaultPath(rel),
        body,
        sourcePath: rel,
        updated_at: nowIso(),
      });
      const noteBytes = byteLength(note);
      if (usedBytes + noteBytes > VAULT_BUDGET_BYTES) {
        skipped += 1;
        skippedForSpace += 1;
        continue;
      }
      usedBytes += noteBytes;
      imported.push(note);
      existingPaths.add(rel);
      added += 1;
    }

    await commit(() => {
      if (imported.length > 0) {
        state.notes = [...imported, ...state.notes];
        state.activeId = imported[0].id;
      }
      state.lastImport = {
        at: nowIso(),
        added,
        skipped,
        vaultHint,
      };
    });
    const spaceHint = skippedForSpace
      ? `（其中 ${skippedForSpace} 篇超出 ${formatKib(VAULT_BUDGET_BYTES)} 容量上限）`
      : "";
    statusEl.textContent = `导入完成：+${added}，跳过 ${skipped}${spaceHint}`;
    agentLogEl.textContent = `已从 Obsidian 库「${vaultHint || "vault"}」导入 ${added} 篇笔记`;
  } catch (error) {
    statusEl.textContent = "导入失败";
    agentLogEl.textContent = `导入失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    importing = false;
    document.querySelector("#import-vault").disabled = false;
    vaultPickerEl.value = "";
  }
}

async function initialize() {
  const host = await window.stabledgePlugin.ready();
  // SDK 也会设置 data-theme；这里再设一次是为兼容不经 SDK 注入的宿主，幂等。
  setTheme(host.theme);
  window.stabledgePlugin.events.on("host.theme_changed", (event) => setTheme(event?.theme));
  applyI18n();
  window.stabledgePlugin.i18n?.onChange?.(() => applyI18n());
  statusEl.textContent = `${host.placement} · ${host.theme}`;
  const stored = await window.stabledgePlugin.storage.get("vault");
  if (stored && typeof stored === "object") {
    // 旧版本把 theme 存进了 vault；现在跟随应用主题，残留字段直接忽略。
    state.version = Number(stored.version) > 0 ? Number(stored.version) : 1;
    state.viewMode = normalizeViewMode(stored.viewMode);
    state.notes = Array.isArray(stored.notes)
      ? stored.notes.filter((note) => note && typeof note.id === "string").map(normalizeNote)
      : [];
    state.lastImport =
      stored.lastImport && typeof stored.lastImport === "object" ? stored.lastImport : null;
    state.activeId =
      typeof stored.activeId === "string" && state.notes.some((note) => note.id === stored.activeId)
        ? stored.activeId
        : (state.notes[0]?.id ?? null);
  } else {
    if (state.notes.length === 0) {
      await createNote(
        "欢迎使用 Obsidian Notes",
        [
          "# Obsidian Notes",
          "",
          "StablEdge 内的 Obsidian 风格笔记工作区。",
          "",
          "- 左侧浏览笔记，右侧支持 **编辑 / 分栏 / 预览**",
          "- Markdown 会实时渲染（标题、列表、代码块、表格等）",
          "- 点击 ⇪ 导入原始 Obsidian 库（选择 vault 文件夹，读取 `.md`）",
          "- 自动跳过 `.obsidian` / `.trash` / `.git`",
          "- 对话 Agent 可通过 Skill 读写已导入笔记",
          "",
          "```js",
          'console.log("Hello from preview");',
          "```",
          "",
          "作者：wuzejian",
          "",
        ].join("\n"),
      );
      return;
    }
  }
  render();
  await persist({ bump: false });
}

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", initialize, { once: true });

/**
 * DOM 事件回调的兜底。persist 失败已经在状态栏提示过，这里只负责别让
 * rejection 逃逸——SDK 装了 unhandledrejection 钩子，逃出去会被当成插件崩溃上报。
 */
function guarded(handler) {
  return () => {
    Promise.resolve()
      .then(handler)
      .catch(() => {});
  };
}

document.querySelector("#new-note").addEventListener(
  "click",
  guarded(() => createNote()),
);

document.querySelector("#import-vault").addEventListener("click", () => {
  vaultPickerEl.click();
});

vaultPickerEl.addEventListener(
  "change",
  guarded(() => importObsidianVault(vaultPickerEl.files)),
);

document.querySelector("#toggle-theme").addEventListener(
  "click",
  guarded(async () => {
    setTheme(currentTheme() === THEME_DARK ? THEME_LIGHT : THEME_DARK);
    await persist();
  }),
);

for (const btn of document.querySelectorAll(".mode-btn")) {
  btn.addEventListener(
    "click",
    guarded(async () => {
      const mode = normalizeViewMode(btn.dataset.mode);
      if (mode === state.viewMode) return;
      state.viewMode = mode;
      applyViewMode();
      await persist({ bump: true });
    }),
  );
}

document.querySelector("#save-note").addEventListener(
  "click",
  guarded(async () => {
    await updateActiveFromInputs();
    await persist();
    statusEl.textContent = "已保存";
  }),
);

document.querySelector("#delete-note").addEventListener(
  "click",
  guarded(async () => {
    const note = activeNote();
    if (!note) return;
    // 引用要在删除前取：删完 note 就不在 state 里了。
    const referenced = blobRefsIn(note.body);
    await commit(() => {
      state.notes = state.notes.filter((item) => item.id !== note.id);
      state.activeId = state.notes[0]?.id ?? null;
    });
    // 落盘成功后再收图；先收的话回滚会留下引用完好但图已消失的笔记。
    await dropOrphanBlobs(referenced);
    statusEl.textContent = "已删除笔记";
  }),
);

document.querySelector("#insert-image").addEventListener("click", () => {
  imagePickerEl.click();
});

imagePickerEl.addEventListener(
  "change",
  guarded(async () => {
    const file = imagePickerEl.files?.[0];
    // 清空 value，否则连续选同一张图不会再触发 change。
    imagePickerEl.value = "";
    if (file) await attachImage(file);
  }),
);

// 截图粘贴：剪贴板里的图片在 iframe 里已经是字节，只能走分片上传。
bodyEl.addEventListener("paste", (event) => {
  const file = [...(event.clipboardData?.items ?? [])]
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .find(Boolean);
  if (!file) return;
  event.preventDefault();
  void attachImage(file).catch(() => {});
});

bodyEl.addEventListener("dragover", (event) => {
  if ([...(event.dataTransfer?.items ?? [])].some((item) => item.kind === "file")) {
    event.preventDefault();
  }
});

bodyEl.addEventListener("drop", (event) => {
  const file = [...(event.dataTransfer?.files ?? [])].find((item) =>
    item.type.startsWith("image/"),
  );
  if (!file) return;
  event.preventDefault();
  void attachImage(file).catch(() => {});
});

searchEl.addEventListener("input", () => {
  searchQuery = searchEl.value;
  renderList();
});

titleEl.addEventListener("input", () => {
  void updateActiveFromInputs().then(() => schedulePersist());
});

bodyEl.addEventListener("input", () => {
  schedulePreview();
  void updateActiveFromInputs().then(() => schedulePersist());
});

window.stabledgePlugin.events.on("agent.custom", (event) => {
  const action = event?.event;
  const payload = event?.payload ?? {};
  void (async () => {
    try {
      if (action === "note_create") {
        await createNote(payload.title, payload.body);
      } else if (action === "note_select" && typeof payload.id === "string") {
        await selectNote(payload.id);
      } else if (action === "note_update" && typeof payload.id === "string") {
        const note = state.notes.find((item) => item.id === payload.id);
        if (!note) throw new Error("note not found");
        await commit(() => {
          if (typeof payload.title === "string") {
            note.title = payload.title.trim().slice(0, 120) || note.title;
          }
          if (typeof payload.body === "string") note.body = payload.body;
          note.updated_at = nowIso();
          state.activeId = note.id;
        });
      } else if (action === "note_delete" && typeof payload.id === "string") {
        await commit(() => {
          state.notes = state.notes.filter((item) => item.id !== payload.id);
          if (state.activeId === payload.id) state.activeId = state.notes[0]?.id ?? null;
        });
      } else if (
        action === "theme_set" &&
        THEMES.has(payload.theme)
      ) {
        setTheme(payload.theme);
        await persist();
      } else {
        agentLogEl.textContent = `忽略未知操作：${String(action)}`;
        return;
      }
      agentLogEl.textContent = `Agent 已执行：${action}`;
      statusEl.textContent = `Agent · ${action}`;
    } catch (error) {
      agentLogEl.textContent = `Agent 失败：${error instanceof Error ? error.message : String(error)}`;
    }
  })();
});
