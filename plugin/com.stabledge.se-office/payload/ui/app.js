// SE Office 模板中心（独立窗口）+ 示例卡「预览」浮层。
// 窗口不发消息：模板以「对话包裹」放进输入框，用户接着写要求再自己发送。界面文字全部来自 payload/i18n/<locale>.json。
const WORKER = { worker_id: "main" };
const PAGES = window.TEMPLATE_PREVIEW_PAGES ?? {};
const LANG_CODES = ["zh", "en", "ja", "ko"];
const LANG_NAMES = { zh: "中文", en: "English", ja: "日本語", ko: "한국어" };
const LANG_SHORT = { zh: "中文", en: "EN", ja: "日本語", ko: "한국어" };
const TYPES = ["all", "word", "excel", "ppt"];
const SCENES = [["rec", "✦"], ["gov", "🏛"], ["biz", "💼"], ["hr", "🗂"], ["fin", "📊"], ["personal", "👤"], ["edu", "🎓"]];
const MEDIA = {
  word: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  excel: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

let api;
let messages = {};
let locale = "zh-CN";
let canSave = false;
let searchSeq = 0;

const state = {
  templates: [],
  loadError: null,
  pinned: [],
  maxPins: 3,
  pinsAvailable: true,
  busy: false,
  view: "browse", // browse | mine | pinned
  type: "all",
  scene: "rec",
  lang: "all",
  langTouched: false,
  q: "",
  hits: null, // 搜索命中的 template_id（按相关度排序）；null 表示没在搜索
};
const modal = { item: null, page: 1, returnFocus: null };
const peek = { item: null, id: "", page: 1, applied: false };

// ---------- 小工具 ----------

const $ = (selector) => document.querySelector(selector);

function t(key, vars) {
  let text = messages[key] ?? key;
  for (const [name, value] of Object.entries(vars ?? {})) text = text.split(`{${name}}`).join(String(value));
  return text;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function img(src, className, alt = "") {
  const node = document.createElement("img");
  node.src = src;
  node.alt = alt;
  if (className) node.className = className;
  return node;
}

const langOf = (value) => {
  const code = String(value ?? "").slice(0, 2).toLowerCase();
  return LANG_CODES.includes(code) ? code : "all";
};
const isMine = (item) => item?.source === "mine";
const pageCount = (item) => (isMine(item) ? 0 : Math.max(1, Number(PAGES[item.template_id]) || 1));
const pageSrc = (id, page) => `./previews/${id}-p${page}.webp`;
const typeIcon = (type) => `./icons/${type}.png`;
const isPinned = (id) => state.pinned.includes(id);
const byId = (id) => state.templates.find((item) => item.template_id === id) ?? null;

function errorText(error) {
  const code = error?.code;
  const message = String(error?.message ?? error);
  return code && !message.startsWith(code) ? `${code}: ${message}` : message;
}

function setStatus(node, text, tone = "") {
  node.textContent = text;
  node.dataset.tone = tone;
}
const showStatus = (text, tone) => setStatus($("#status"), text, tone);
const showError = (error) => showStatus(errorText(error), "error");

function applyStaticText() {
  document.documentElement.lang = locale || "zh-CN";
  document.title = t("app.title");
  // 宿主标题栏显示「插件名 · 窗口标题」，后半段跟随界面语言（浮层里不调）
  if ($("#peek").hidden && api?.ui?.setTitle) {
    Promise.resolve()
      .then(() => api.ui.setTitle(t("app.window_title")))
      .catch(() => {});
  }
  for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) node.placeholder = t(node.dataset.i18nPlaceholder);
  $("#side").setAttribute("aria-label", t("nav.label"));
  $("#langs").setAttribute("aria-label", t("lang.group"));
  $("#m-close").setAttribute("aria-label", t("modal.close"));
  for (const id of ["#m-prev", "#p-prev"]) $(id).setAttribute("aria-label", t("modal.prev"));
  for (const id of ["#m-next", "#p-next"]) $(id).setAttribute("aria-label", t("modal.next"));
  const hot = $("#hot");
  hot.replaceChildren(el("span", "", t("search.hot")));
  for (const term of t("search.hot_terms").split("|").filter(Boolean)) {
    const button = el("button", "", term);
    button.type = "button";
    button.addEventListener("click", () => {
      $("#q").value = term;
      setQuery(term);
    });
    hot.append(button);
  }
}

// ---------- 放入输入框（对话包裹） ----------

const CHIP_ERRORS = {
  PLUGIN_CHAT_CHIP_NO_COMPOSER: "err.no_composer",
  PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED: "err.activation",
  PLUGIN_CHAT_CHIP_PLUGIN_DISABLED: "err.disabled",
  PLUGIN_CHAT_CHIP_POINTER_UNAVAILABLE: "err.drag",
  PLUGIN_CHIP_DRAG_POINTER_UNAVAILABLE: "err.drag",
  PLUGIN_CHIP_DRAG_RELAY_UNAVAILABLE: "err.relay",
};
const chipErrorText = (error) =>
  CHIP_ERRORS[error?.code] ? t(CHIP_ERRORS[error.code]) : t("err.insert_failed", { e: errorText(error).slice(0, 200) });

// 必须在点击处理函数里同步调用（宿主核实用户激活），前面不要有 await。
function insertChip(chip, okText, report) {
  const chat = api?.chat;
  if (!chat?.insertChip) {
    report({ ok: false, text: t("err.unsupported") });
    return;
  }
  let pending;
  try {
    pending = chat.insertChip(chip);
  } catch (error) {
    pending = Promise.reject(error);
  }
  Promise.resolve(pending)
    .then(() => report({ ok: true, text: okText }))
    .catch((error) => report({ ok: false, text: chipErrorText(error) }));
}

const insertTemplate = (item, report) => insertChip(item.chip, t("status.inserted", { name: item.name }), report);
const toStatus = (result) => showStatus(result.text, result.ok ? "success" : "error");

function onImportClick() {
  insertChip({ chip: "import-mine", label: t("import.title").slice(0, 40) }, t("import.inserted"), toStatus);
}

// 按住预览大图拖到主窗口输入框。startChipDrag 必须在 pointerdown 里同步调用。
function onPageDragStart(event) {
  const item = modal.item;
  const chat = api?.chat;
  if (!item || !chat?.startChipDrag || event.button !== 0) return;
  event.preventDefault();
  const status = $("#m-status");
  let pending;
  try {
    pending = chat.startChipDrag(event, item.chip);
  } catch (error) {
    setStatus(status, chipErrorText(error), "error");
    return;
  }
  Promise.resolve(pending)
    .then((result) => {
      if (result?.inserted) setStatus(status, t("status.inserted", { name: item.name }), "success");
      else setStatus(status, t("drag.missed"));
    })
    .catch((error) => setStatus(status, chipErrorText(error), "error"));
}

// ---------- 数据 ----------

async function loadTemplates() {
  try {
    const { output } = await api.worker.invoke(WORKER, "template.list", { locale }, { timeout_ms: 15000 });
    state.templates = Array.isArray(output?.templates) ? output.templates : [];
    state.loadError = null;
  } catch (error) {
    state.templates = [];
    state.loadError = errorText(error).slice(0, 200);
  }
}

function applyPins(output) {
  state.pinned = Array.isArray(output?.pinned) ? output.pinned : [];
  state.maxPins = Number(output?.max) || 3;
  state.pinsAvailable = output?.available !== false;
}

async function loadPins() {
  try {
    const { output } = await api.worker.invoke(WORKER, "pins.get", {}, { timeout_ms: 10000 });
    applyPins(output);
  } catch (error) {
    state.pinsAvailable = false;
    showError(error);
  }
}

async function togglePin(item) {
  if (state.busy) return null;
  const pinned = isPinned(item.template_id);
  if (!pinned && state.pinned.length >= state.maxPins) return { ok: false, text: t("status.pin_limit", { max: state.maxPins }) };
  const next = pinned ? state.pinned.filter((id) => id !== item.template_id) : [...state.pinned, item.template_id];
  state.busy = true;
  render();
  try {
    const { output } = await api.worker.invoke(WORKER, "pins.set", { template_ids: next }, { timeout_ms: 10000 });
    applyPins(output);
    return { ok: true, text: t(pinned ? "status.unpinned" : "status.pinned", { name: item.name }) };
  } catch (error) {
    return { ok: false, text: t("status.save_failed", { e: errorText(error).slice(0, 200) }) };
  } finally {
    state.busy = false;
    render();
  }
}

async function removeMine(item) {
  if (state.busy) return;
  state.busy = true;
  try {
    await api.worker.invoke(WORKER, "mine.remove", { mine_id: item.mine_id }, { timeout_ms: 10000 });
    await loadTemplates();
    await loadPins();
    showStatus(t("status.removed", { name: item.name }), "success");
  } catch (error) {
    showError(error);
  } finally {
    state.busy = false;
    render();
  }
}

// 搜索交给 Worker 的 template.search（和 Agent 用同一套跨语言检索）；语言筛选在界面上做，方便提示「其他语言里有 N 个」。
async function runSearch() {
  const query = state.q.trim();
  const seq = ++searchSeq;
  if (!query) {
    state.hits = null;
    render();
    return;
  }
  try {
    const { output } = await api.worker.invoke(
      WORKER,
      "template.search",
      { query, type: state.type, lang: "all", limit: 50, locale },
      { timeout_ms: 10000 },
    );
    if (seq !== searchSeq) return;
    state.hits = output?.matched ? output.results.map((item) => item.template_id) : [];
  } catch (error) {
    if (seq !== searchSeq) return;
    state.hits = localSearch(query);
    showError(error);
  }
  render();
}

function localSearch(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return state.templates
    .filter((item) => {
      const text = `${item.name} ${item.kw ?? ""} ${item.description ?? ""}`.toLowerCase();
      return words.some((word) => text.includes(word));
    })
    .map((item) => item.template_id);
}

let searchTimer = 0;
function setQuery(value) {
  state.q = value;
  if (state.view !== "browse") state.view = "browse";
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void runSearch(), 180);
  if (!value.trim()) void runSearch();
}

// ---------- 列表 ----------

function matchesFilters(item, { ignoreLang = false } = {}) {
  if (state.type !== "all" && item.type !== state.type) return false;
  if (!ignoreLang && state.lang !== "all" && item.lang !== state.lang) return false;
  return true;
}

function coverOf(item) {
  const cover = el("div", "cover");
  cover.tabIndex = 0;
  cover.setAttribute("role", "button");
  cover.setAttribute("aria-label", t("card.preview_of", { name: item.name }));
  if (isMine(item)) {
    const box = el("div", "mine-cover");
    box.append(img(typeIcon(item.type)), el("span", "", item.filename));
    cover.append(box);
  } else {
    if (item.type === "ppt") cover.classList.add("slide");
    // 封面用专门按卡片尺寸渲染的缩略图（1x / 2x），大预览页缩到卡片大小时小字会糊
    const shot = img(`./previews/${item.template_id}-t1.webp`, "shot");
    shot.srcset = `./previews/${item.template_id}-t1.webp 1x, ./previews/${item.template_id}-t2.webp 2x`;
    shot.loading = "lazy";
    cover.append(shot);
  }
  cover.append(img(typeIcon(item.type), "type-ico badge-type"), el("span", "badge-lang", LANG_SHORT[item.lang] ?? item.lang));
  return cover;
}

function card(item) {
  const node = el("article", "card");
  const cover = coverOf(item);
  const pinned = isPinned(item.template_id);
  const star = el("button", "star", pinned ? "★" : "☆");
  star.type = "button";
  star.setAttribute("aria-pressed", String(pinned));
  star.title = t(pinned ? "card.unpin" : "card.pin");
  star.setAttribute("aria-label", star.title);
  star.disabled = state.busy || !state.pinsAvailable;
  star.addEventListener("click", async (event) => {
    event.stopPropagation();
    const result = await togglePin(item);
    if (result) showStatus(result.text, result.ok ? "success" : "error");
  });
  const actions = el("div", "hover-actions");
  const insert = el("button", "se-btn se-btn--primary", t("card.insert"));
  insert.type = "button";
  insert.addEventListener("click", (event) => {
    event.stopPropagation();
    insertTemplate(item, toStatus);
  });
  const preview = el("button", "se-btn se-btn--secondary", t("card.preview"));
  preview.type = "button";
  preview.addEventListener("click", (event) => {
    event.stopPropagation();
    openModal(item, cover);
  });
  actions.append(insert, preview);
  cover.append(star, actions);
  cover.addEventListener("click", () => openModal(item, cover));
  cover.addEventListener("keydown", (event) => {
    if (event.target === cover && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      openModal(item, cover);
    }
  });

  const name = el("p", "card-name", item.name);
  name.title = item.name;
  const meta = el("p", "card-meta");
  if (item.new) meta.append(el("span", "tag-new", t("card.new")));
  meta.append(el("span", "", isMine(item) ? t("mine.mine") : t(`scene.${item.scene}`)));
  if (!isMine(item)) {
    const count = pageCount(item);
    meta.append(el("span", "", "·"), el("span", "", t(item.type === "ppt" ? "card.slides" : "card.pages", { n: count })));
  } else {
    const remove = el("button", "card-remove", t("card.remove"));
    remove.type = "button";
    remove.title = t("card.remove_title");
    remove.addEventListener("click", () => void removeMine(item));
    meta.append(remove);
  }
  node.append(cover, name, meta);
  return node;
}

function navButton(label, icon, current, count, onClick) {
  const button = el("button", "nav-item");
  button.type = "button";
  button.append(icon, el("span", "", label));
  if (count !== null && count !== undefined) button.append(el("span", "count", String(count)));
  button.setAttribute("aria-current", String(current));
  button.addEventListener("click", onClick);
  return button;
}

function goBrowse(patch) {
  Object.assign(state, patch, { view: "browse" });
  if (state.q.trim()) void runSearch();
  render();
}

function renderNav() {
  const builtin = state.templates.filter((item) => !isMine(item));
  const mine = state.templates.filter(isMine);
  $("#nav-type").replaceChildren(
    ...TYPES.map((type) =>
      navButton(
        t(`type.${type}`),
        img(typeIcon(type), "type-ico"),
        state.view === "browse" && state.type === type,
        builtin.filter((item) => type === "all" || item.type === type).length,
        () => goBrowse({ type }),
      ),
    ),
  );
  $("#nav-scene").replaceChildren(
    ...SCENES.map(([scene, icon]) =>
      navButton(t(`scene.${scene}`), el("span", "dot", icon), state.view === "browse" && !state.q && state.scene === scene, null, () => {
        $("#q").value = "";
        state.q = "";
        state.hits = null;
        goBrowse({ scene });
      }),
    ),
  );
  $("#nav-mine").replaceChildren(
    navButton(t("mine.mine"), img(typeIcon("mine"), "type-ico"), state.view === "mine", mine.length, () => {
      state.view = "mine";
      render();
    }),
    navButton(t("mine.pinned"), el("span", "dot star-dot", "★"), state.view === "pinned", state.pinned.length, () => {
      state.view = "pinned";
      render();
    }),
  );
  const current = langOf(locale);
  $("#langs").replaceChildren(
    ...["all", ...LANG_CODES].map((code) => {
      const button = el("button", "chip", code === "all" ? t("lang.all") : LANG_NAMES[code]);
      button.type = "button";
      if (code === current) button.append(el("span", "cur", t("lang.current")));
      button.setAttribute("aria-pressed", String(state.lang === code));
      button.addEventListener("click", () => {
        state.lang = code;
        state.langTouched = true;
        render();
      });
      return button;
    }),
  );
}

function section(title, sub, items, extra) {
  const wrap = el("section");
  const head = el("div", "section-title", title);
  head.append(el("small", "", sub ?? ""));
  const grid = el("div", "grid");
  if (extra) grid.append(extra);
  for (const item of items) grid.append(card(item));
  wrap.append(head, grid);
  return wrap;
}

function emptyBox(title, text, extra) {
  const box = el("div", "empty-box");
  box.append(img("./icons/logo.png"), el("h3", "", title), el("p", "", text));
  if (extra) box.append(extra);
  return box;
}

function localFilter(items) {
  const query = state.q.trim().toLowerCase();
  if (!query) return items;
  return items.filter((item) => `${item.name} ${item.kw ?? ""} ${item.description ?? ""}`.toLowerCase().includes(query));
}

function render() {
  renderNav();
  const box = $("#sections");
  box.replaceChildren();
  let shown;
  const query = state.q.trim();
  if (state.view === "mine") {
    $("#title").textContent = t("mine.mine");
    const items = localFilter(state.templates.filter((item) => isMine(item) && matchesFilters(item, { ignoreLang: true })));
    shown = items.length;
    const importCard = el("button", "import");
    importCard.type = "button";
    importCard.append(el("b", "", "+"), el("span", "", t("import.title")), el("small", "", t("import.hint")));
    importCard.addEventListener("click", onImportClick);
    box.append(section(t("mine.mine"), t("section.mine_sub"), items, importCard));
    if (!items.length && !query) box.append(emptyBox(t("empty.none"), t("empty.mine")));
  } else if (state.view === "pinned") {
    $("#title").textContent = t("mine.pinned");
    const items = state.pinned.map(byId).filter(Boolean);
    shown = items.length;
    if (items.length) {
      box.append(section(t("section.pinned"), t("section.pinned_sub", { max: state.maxPins, n: state.pinned.length }), items));
    } else {
      box.append(emptyBox(t("empty.none"), t("empty.pinned")));
    }
  } else if (query) {
    $("#title").textContent = t("title.search", { q: query });
    const hits = (state.hits ?? []).map(byId).filter(Boolean);
    const items = hits.filter((item) => matchesFilters(item));
    shown = items.length;
    // 当前语言之外的命中数：给一个「在全部语言里有 N 个结果」的入口
    const all = hits.filter((item) => matchesFilters(item, { ignoreLang: true })).length;
    let extra = null;
    if (state.lang !== "all" && all > items.length) {
      extra = el("button", "chip more-langs", t("empty.elsewhere", { n: all }));
      extra.type = "button";
      extra.addEventListener("click", () => {
        state.lang = "all";
        state.langTouched = true;
        render();
      });
    }
    if (items.length) {
      const result = section(t("section.results"), t("section.count", { n: items.length }), items);
      if (extra) result.querySelector(".section-title").append(extra);
      box.append(result);
    } else if (state.hits !== null) {
      box.append(emptyBox(t("empty.no_result", { q: query }), t("empty.tip"), extra));
    }
  } else {
    $("#title").textContent = state.type === "all" ? t("title.all") : t(`type.${state.type}`);
    const pool = state.templates.filter((item) => !isMine(item) && matchesFilters(item));
    if (state.scene !== "rec") {
      const items = pool.filter((item) => item.scene === state.scene);
      shown = items.length;
      if (items.length) box.append(section(t(`scene.${state.scene}`), t("section.count", { n: items.length }), items));
    } else {
      shown = pool.length;
      const rec = pool.filter((item) => item.rec);
      if (rec.length) box.append(section(t("section.rec"), t("section.rec_sub"), rec));
      for (const [scene] of SCENES.slice(1)) {
        const items = pool.filter((item) => item.scene === scene && !item.rec);
        if (items.length) box.append(section(t(`scene.${scene}`), t("section.count", { n: items.length }), items));
      }
    }
    if (!box.children.length && !state.loadError) box.append(emptyBox(t("empty.none"), t("empty.tip")));
  }
  $("#total").textContent = t("section.total", { n: shown });
  if (modal.item) renderModal();
}

// ---------- 预览模态窗 ----------

function metaRows(item) {
  const rows = [
    [t("modal.type"), t(`type.${item.type}`)],
    [t("modal.lang"), LANG_NAMES[item.lang] ?? item.lang],
  ];
  if (isMine(item)) {
    rows.push([t("modal.file"), item.path]);
  } else {
    rows.push([t("modal.page"), item.page_size ?? "A4"]);
    if (item.font) rows.push([t("modal.font"), item.font]);
    rows.push([t("modal.length"), t(item.type === "ppt" ? "card.slides" : "card.pages", { n: pageCount(item) })]);
    rows.push([t("modal.file"), item.filename]);
    rows.push([
      t("modal.source"),
      item.origin ? `${item.origin.publisher} · ${item.origin.license}` : t("modal.source_original"),
    ]);
  }
  return rows;
}

function renderModal() {
  const item = modal.item;
  if (!item) return;
  const mine = isMine(item);
  const total = pageCount(item);
  $("#m-page").hidden = mine;
  $("#m-mine").hidden = !mine;
  $("#m-prev").hidden = mine;
  $("#m-next").hidden = mine;
  $("#m-page-no").hidden = mine;
  if (!mine) {
    $("#m-page").src = pageSrc(item.template_id, modal.page);
    $("#m-page").alt = t("modal.page_alt", { name: item.name, n: modal.page });
    $("#m-page-no").textContent = `${modal.page} / ${total}`;
    $("#m-prev").disabled = modal.page <= 1;
    $("#m-next").disabled = modal.page >= total;
  }
  for (const thumb of $("#m-strip").children) {
    thumb.setAttribute("aria-current", String(Number(thumb.dataset.page) === modal.page));
  }
  const pin = $("#m-pin");
  pin.textContent = t(isPinned(item.template_id) ? "modal.unpin" : "modal.pin");
  pin.disabled = state.busy || !state.pinsAvailable;
  $("#m-save").hidden = !canSave || mine;
  $("#m-save").disabled = state.busy;
}

function openModal(item, origin) {
  modal.item = item;
  modal.page = 1;
  modal.returnFocus = origin ?? null;
  const mine = isMine(item);
  $("#m-type-ico").src = typeIcon(item.type);
  $("#m-scene").textContent = mine ? t("mine.mine") : t(`scene.${item.scene}`);
  $("#m-lang").textContent = LANG_SHORT[item.lang] ?? item.lang;
  $("#m-name").textContent = item.name;
  $("#m-desc").textContent = mine ? `${item.description ? `${item.description} ` : ""}${t("modal.mine_note")}` : item.description;
  const meta = $("#m-meta");
  meta.replaceChildren();
  for (const [label, value] of metaRows(item)) meta.append(el("dt", "", label), el("dd", "", value));
  const mineBox = $("#m-mine");
  mineBox.replaceChildren(img(typeIcon(item.type)), el("span", "", item.filename ?? ""));
  setStatus($("#m-status"), "");
  $("#m-strip").replaceChildren(
    ...Array.from({ length: mine ? 0 : pageCount(item) }, (_, index) => {
      const button = el("button", item.type === "ppt" ? "strip-item wide" : "strip-item");
      button.type = "button";
      button.dataset.page = String(index + 1);
      button.setAttribute("aria-label", t("modal.page_alt", { name: item.name, n: index + 1 }));
      button.append(img(pageSrc(item.template_id, index + 1)));
      button.addEventListener("click", () => goPage(index + 1));
      return button;
    }),
  );
  $("#m-strip").hidden = mine || pageCount(item) < 2;
  $("#m-drag-hint").hidden = !api?.chat?.startChipDrag;
  $("#overlay").hidden = false;
  renderModal();
  $("#m-close").focus();
}

function closeModal() {
  if ($("#overlay").hidden) return;
  $("#overlay").hidden = true;
  modal.item = null;
  modal.returnFocus?.focus?.();
}

function goPage(page) {
  if (!modal.item || isMine(modal.item)) return;
  modal.page = Math.min(Math.max(1, page), pageCount(modal.item));
  renderModal();
}

async function onModalPin() {
  if (!modal.item) return;
  const result = await togglePin(modal.item);
  if (result) setStatus($("#m-status"), result.text, result.ok ? "success" : "error");
}

// ---------- 保存副本 ----------

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function onSaveCopy() {
  const item = modal.item;
  if (!item || isMine(item) || state.busy) return;
  const status = $("#m-status");
  state.busy = true;
  renderModal();
  setStatus(status, t("modal.preparing"));
  let ref = null;
  try {
    const { output } = await api.worker.invoke(WORKER, "template.file", { template_id: item.template_id }, { timeout_ms: 20000 });
    const mediaType = MEDIA[item.type];
    const blob = new Blob([base64ToBytes(output.base64)], { type: mediaType });
    ref = await api.storage.blob.put(blob, { media_type: mediaType, filename: output.filename });
    const result = await api.files.exportBlob(ref, { suggested_filename: output.filename });
    if (result?.cancelled) setStatus(status, t("modal.save_cancelled"));
    else setStatus(status, t("modal.saved", { file: output.filename }), "success");
  } catch (error) {
    if (error?.code === "PLUGIN_WORKSPACE_PERMISSION_DENIED") setStatus(status, t("modal.save_perm"), "error");
    else setStatus(status, t("status.save_failed", { e: errorText(error).slice(0, 200) }), "error");
  } finally {
    if (ref) api.storage.blob.delete(ref.blob_id).catch(() => {});
    state.busy = false;
    renderModal();
  }
}

// ---------- 示例卡「预览」浮层 ----------
// 浮层里只能调 ready / worker.invoke / storage.get / ui.close / starterView.apply，其余接口一律被拒，这里不碰。

const APPLY_ERRORS = {
  PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED: "err.activation",
  PLUGIN_STARTER_VIEW_CARD_NOT_FOUND: "peek.err_card_gone",
  PLUGIN_STARTER_VIEW_NOT_DECLARED: "peek.err_not_declared",
  PLUGIN_STARTER_VIEW_PLUGIN_DISABLED: "peek.err_disabled",
  PLUGIN_WORKSPACE_NOT_ACTIVE: "peek.err_done",
};

function peekContext(host) {
  try {
    const context = api.starterView?.context?.();
    if (context) return context;
  } catch {
    // 当作不在浮层里
  }
  return host?.initial_context?.starter_view ?? null;
}

function renderPeek() {
  const item = peek.item;
  const mine = item ? isMine(item) : !PAGES[peek.id];
  const total = item ? pageCount(item) : Math.max(1, Number(PAGES[peek.id]) || 1);
  document.title = t("peek.title");
  $("#p-name").textContent = item?.name ?? "SE Office";
  $("#p-type-ico").src = typeIcon(item?.type ?? "all");
  $("#p-page").hidden = mine;
  $("#p-mine").hidden = !mine;
  $("#p-prev").hidden = mine;
  $("#p-next").hidden = mine;
  $("#p-page-no").hidden = mine;
  if (mine) {
    $("#p-mine").replaceChildren(img(typeIcon(item?.type ?? "mine")), el("span", "", item?.filename ?? ""));
  } else {
    $("#p-page").src = pageSrc(peek.id, peek.page);
    $("#p-page").alt = t("modal.page_alt", { name: item?.name ?? "", n: peek.page });
    $("#p-page-no").textContent = `${peek.page} / ${total}`;
    $("#p-prev").disabled = peek.page <= 1;
    $("#p-next").disabled = peek.page >= total;
  }
  $("#p-meta").textContent = item ? (mine ? `${item.path}` : item.description) : "";
  $("#p-apply").disabled = peek.applied || !api.starterView?.apply;
}

function peekGo(page) {
  const total = peek.item ? pageCount(peek.item) : Math.max(1, Number(PAGES[peek.id]) || 1);
  peek.page = Math.min(Math.max(1, page), total);
  renderPeek();
}

// 必须是点击的同步处理函数，apply 前面不能有 await；成功后宿主关闭浮层。
function onPeekApply() {
  if (peek.applied) return;
  peek.applied = true; // 每个浮层只认一次 apply
  renderPeek();
  const status = $("#p-status");
  setStatus(status, t("peek.applying"));
  let pending;
  try {
    pending = api.starterView.apply();
  } catch (error) {
    pending = Promise.reject(error);
  }
  Promise.resolve(pending)
    .then(() => setStatus(status, t("peek.applied"), "success"))
    .catch((error) =>
      setStatus(
        status,
        APPLY_ERRORS[error?.code] ? t(APPLY_ERRORS[error.code]) : t("peek.failed", { e: errorText(error).slice(0, 160) }),
        "error",
      ),
    );
}

async function runPeek(context) {
  $("#app").hidden = true;
  $("#peek").hidden = false;
  const ref = typeof context.ref === "string" ? context.ref : "";
  peek.id = ref || String(context.card_id ?? "").replace(/^pin-/, "");
  $("#p-prev").addEventListener("click", () => peekGo(peek.page - 1));
  $("#p-next").addEventListener("click", () => peekGo(peek.page + 1));
  $("#p-page").addEventListener("click", () => {
    const total = peek.item ? pageCount(peek.item) : Math.max(1, Number(PAGES[peek.id]) || 1);
    peekGo(peek.page < total ? peek.page + 1 : 1);
  });
  $("#p-apply").addEventListener("click", onPeekApply);
  document.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") peekGo(peek.page - 1);
    else if (event.key === "ArrowRight") peekGo(peek.page + 1);
    else if (event.key === "Escape") Promise.resolve().then(() => api.ui.close()).catch(() => {});
  });
  renderPeek();
  if (!api.starterView?.apply) setStatus($("#p-status"), t("peek.unsupported"), "error");
  // 名称、说明来自 Worker；读不到时只显示页面图，不影响放入
  await loadTemplates();
  peek.item = byId(peek.id) ?? byId(peek.id.replace(/^mine-/, "mine:"));
  if (peek.item) peek.id = peek.item.template_id;
  renderPeek();
}

// ---------- 启动 ----------

function onLocaleChange(next) {
  messages = next?.messages ?? api.i18n?.messages ?? messages;
  locale = next?.locale ?? api.i18n?.locale ?? locale;
  if (!state.langTouched) state.lang = langOf(locale);
  applyStaticText();
  if (!$("#peek").hidden) {
    renderPeek();
    return;
  }
  // 包裹里的说明文字跟随界面语言，重新取一次列表
  void loadTemplates().then(() => {
    render();
    if (state.q.trim()) void runSearch();
  });
}

async function initialize() {
  api = window.stabledgePlugin;
  const host = await api.ready(); // 尽早 ready，窗口才会立即显示
  messages = host?.messages ?? api.i18n?.messages ?? {};
  locale = host?.locale ?? api.i18n?.locale ?? "zh-CN";
  state.lang = langOf(locale);
  const peekCtx = peekContext(host);
  if (peekCtx) $("#peek").hidden = false; // 先标记浮层，applyStaticText 才不会去改窗口标题
  applyStaticText();
  if (api.i18n?.onChange) api.i18n.onChange(() => onLocaleChange(null));
  else api.events?.on?.("host.locale_changed", (payload) => onLocaleChange(payload));

  if (peekCtx) {
    await runPeek(peekCtx);
    return;
  }
  const granted = new Set(host.granted_permissions ?? []);
  canSave = granted.has("files.dialog") && granted.has("storage.blob");

  $("#search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    state.q = $("#q").value;
    state.view = "browse";
    void runSearch();
    $("#q").focus();
  });
  $("#q").addEventListener("input", (event) => setQuery(event.target.value));
  $("#q").addEventListener("keydown", (event) => {
    if (event.key === "Escape" && $("#q").value) {
      event.stopPropagation();
      $("#q").value = "";
      setQuery("");
    }
  });
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      $("#q").focus();
      $("#q").select();
    }
  });
  $("#m-close").addEventListener("click", closeModal);
  $("#m-insert").addEventListener("click", () => {
    if (modal.item) insertTemplate(modal.item, (result) => setStatus($("#m-status"), result.text, result.ok ? "success" : "error"));
  });
  $("#m-page").addEventListener("pointerdown", onPageDragStart);
  $("#m-page").addEventListener("dragstart", (event) => event.preventDefault());
  $("#m-prev").addEventListener("click", () => goPage(modal.page - 1));
  $("#m-next").addEventListener("click", () => goPage(modal.page + 1));
  $("#m-pin").addEventListener("click", () => void onModalPin().catch(showError));
  $("#m-save").addEventListener("click", () => void onSaveCopy().catch(showError));
  $("#overlay").addEventListener("click", (event) => {
    if (event.target === event.currentTarget) closeModal();
  });
  document.addEventListener("keydown", (event) => {
    if ($("#overlay").hidden) return;
    if (event.key === "Escape") closeModal();
    else if (event.key === "ArrowLeft") goPage(modal.page - 1);
    else if (event.key === "ArrowRight") goPage(modal.page + 1);
  });

  showStatus(t("status.loading"));
  await loadTemplates();
  showStatus("");
  await loadPins();
  if (state.loadError) showStatus(t("status.load_failed", { e: state.loadError }), "error");
  else if (!state.pinsAvailable) showStatus(t("status.pins_unavailable"), "error");
  render();
  // 只有安装包内开发截图用：#view=mine / #q=xxx / #lang=xx / #hover / #modal=<id>
  devHash();
}

function devHash() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get("view")) state.view = params.get("view");
  if (params.get("type")) state.type = params.get("type");
  if (params.get("q")) {
    $("#q").value = params.get("q");
    state.q = params.get("q");
    void runSearch();
  }
  render();
  if (params.has("hover")) document.querySelector(".card")?.classList.add("force-hover");
  if (params.get("modal")) {
    const item = byId(params.get("modal"));
    if (item) openModal(item);
  }
}

const start = () => initialize().catch(showError);
if (window.stabledgePlugin) start();
else window.addEventListener("stabledge:ready", start, { once: true });
