// StablEdge HTML 脚本预览桥（宿主注入，带 data-se-injected）。
//
// 只在预览 iframe 的顶层文档里运行（页面自己嵌的子 frame 不跑）。与宿主之间只走 postMessage，
// 消息都带 channel = "stabledge.htmlPreview"。宿主必须把收到的一切当成「页面数据，不可信」：
// 页面脚本同样能发同名消息。
//
// 页面 → 宿主：
//   ready           { scrollX, scrollY, title }            DOMContentLoaded 之后
//   scroll          { scrollX, scrollY }                   节流 200ms
//   resource-error  { tag, url }                           img / script / link 等加载失败
//   csp-blocked     { directive, url }                     被联网档位拦下的请求
//   script-error    { message }                            未捕获的脚本错误
//   snapshot        { requestId, html, scrollX, scrollY, blankCanvases }
//   snapshot-error  { requestId, reason }
//   selection       { text, rect:{left,top,right,bottom}, anchorSelector, scroll:{x,y} }
//                   左键 pointerup、Shift / 方向键 keyup 后读选区；折叠或为空时 text 为 ""（清空）。rect 为
//                   iframe 视口 CSS 像素，scroll 为当时的 scrollX/scrollY；每秒最多 SELECTION_RATE_LIMIT 条
// 宿主 → 页面：
//   restore-scroll  { scrollX, scrollY }                   重载后恢复滚动位置
//   snapshot-request { requestId }                         评论时冻结：序列化当前 DOM
//
// 每类上报最多 REPORT_LIMIT 条，避免出错的动画页把宿主刷爆。
(() => {
  "use strict";
  const CHANNEL = "stabledge.htmlPreview";
  const INJECTED_ATTR = "data-se-injected";
  const REPORT_LIMIT = 20;
  const SCROLL_THROTTLE_MS = 200;
  const RESTORE_RETRY_MS = 500;
  const SNAPSHOT_MAX_CHARS = 32 * 1024 * 1024;
  const IMAGE_INLINE_BUDGET_CHARS = 24 * 1024 * 1024;
  // 以下两个与 bridgeProtocol.ts 的 SELECTION_TEXT_MAX_CHARS / SELECTION_SELECTOR_MAX_CHARS 一致。
  const SELECTION_TEXT_MAX_CHARS = 4000;
  const SELECTION_SELECTOR_MAX_CHARS = 500;
  const SELECTION_RATE_LIMIT = 10;
  const SELECTION_RATE_WINDOW_MS = 1000;
  const PRIMARY_BUTTON = 0;

  const parentWin = window.parent;
  if (!parentWin || parentWin === window || parentWin !== window.top) return;
  if (window.__stabledgePreviewBridge) return;
  Object.defineProperty(window, "__stabledgePreviewBridge", { value: true });

  const origins = location.ancestorOrigins;
  const targetOrigin = origins && origins.length > 0 ? origins[0] : "*";
  const counts = Object.create(null);

  function post(type, payload) {
    try {
      parentWin.postMessage(Object.assign({ channel: CHANNEL, type }, payload), targetOrigin);
    } catch (_) {
      /* 宿主已卸载 */
    }
  }

  function report(type, payload) {
    counts[type] = (counts[type] || 0) + 1;
    if (counts[type] <= REPORT_LIMIT) post(type, payload);
  }

  function pageUrl(raw) {
    try {
      const url = new URL(raw, location.href);
      return url.origin === location.origin ? url.pathname.split("/").slice(3).join("/") : url.href;
    } catch (_) {
      return String(raw || "");
    }
  }

  // ---------- 滚动 ----------
  let scrollTimer = 0;
  let userScrolled = false;
  window.addEventListener(
    "scroll",
    () => {
      userScrolled = true;
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => {
        scrollTimer = 0;
        post("scroll", { scrollX: window.scrollX, scrollY: window.scrollY });
      }, SCROLL_THROTTLE_MS);
    },
    { passive: true },
  );

  function restoreScroll(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    window.scrollTo(x, y);
    userScrolled = false;
    // 异步渲染的页面加载后才撑开高度：用户没动过就再补一次。
    const retry = () => {
      if (!userScrolled) window.scrollTo(x, y);
    };
    if (document.readyState === "complete") setTimeout(retry, RESTORE_RETRY_MS);
    else window.addEventListener("load", () => setTimeout(retry, RESTORE_RETRY_MS), { once: true });
  }

  // ---------- 加载失败与报错 ----------
  window.addEventListener(
    "error",
    (event) => {
      const target = event.target;
      if (target && target !== window && target.tagName) {
        const tag = String(target.tagName).toLowerCase();
        report("resource-error", { tag, url: pageUrl(target.currentSrc || target.src || target.href) });
        return;
      }
      report("script-error", { message: String(event.message || "") });
    },
    true,
  );
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    report("script-error", { message: String((reason && reason.message) || reason || "") });
  });
  document.addEventListener("securitypolicyviolation", (event) => {
    report("csp-blocked", { directive: event.effectiveDirective, url: pageUrl(event.blockedURI) });
  });

  // ---------- 冻结快照 ----------
  function pairs(live, cloned, selector) {
    const a = live.querySelectorAll(selector);
    const b = cloned.querySelectorAll(selector);
    const out = [];
    for (let i = 0; i < a.length && i < b.length; i += 1) out.push([a[i], b[i]]);
    return out;
  }

  function sizeStyle(el) {
    const rect = el.getBoundingClientRect();
    return `width:${rect.width}px;height:${rect.height}px;`;
  }

  function freezeCanvases(cloned) {
    let blank = 0;
    for (const [live, copy] of pairs(document, cloned, "canvas")) {
      const img = document.createElement("img");
      for (const attr of Array.from(copy.attributes)) img.setAttribute(attr.name, attr.value);
      img.setAttribute("style", `${copy.getAttribute("style") || ""};${sizeStyle(live)}`);
      let url = "";
      try {
        url = live.toDataURL("image/png");
      } catch (_) {
        url = "";
      }
      if (!url || url === "data:,") {
        blank += 1;
        img.setAttribute("data-se-blank-canvas", "");
      } else {
        img.setAttribute("src", url);
      }
      copy.replaceWith(img);
    }
    return blank;
  }

  function freezeForms(cloned) {
    for (const [live, copy] of pairs(document, cloned, "input")) {
      if (live.type === "checkbox" || live.type === "radio") {
        if (live.checked) copy.setAttribute("checked", "");
        else copy.removeAttribute("checked");
      } else if (live.type !== "password" && live.type !== "file") {
        copy.setAttribute("value", live.value);
      }
    }
    for (const [live, copy] of pairs(document, cloned, "textarea")) copy.textContent = live.value;
    for (const [live, copy] of pairs(document, cloned, "select")) {
      const options = copy.querySelectorAll("option");
      Array.from(live.options).forEach((option, i) => {
        if (!options[i]) return;
        if (option.selected) options[i].setAttribute("selected", "");
        else options[i].removeAttribute("selected");
      });
    }
  }

  // 冻结页放在宿主的静态 iframe 里，读不到预览端口：同源图片转成 data URL，其余写成绝对地址。
  function freezeImages(cloned) {
    let budget = IMAGE_INLINE_BUDGET_CHARS;
    for (const [live, copy] of pairs(document, cloned, "img")) {
      copy.removeAttribute("srcset");
      const src = live.currentSrc || live.src;
      if (!src) continue;
      let sameOrigin = false;
      try {
        sameOrigin = new URL(src).origin === location.origin;
      } catch (_) {
        sameOrigin = false;
      }
      if (sameOrigin && live.complete && live.naturalWidth > 0 && budget > 0) {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = live.naturalWidth;
          canvas.height = live.naturalHeight;
          canvas.getContext("2d").drawImage(live, 0, 0);
          const url = canvas.toDataURL("image/png");
          if (url.length <= budget) {
            budget -= url.length;
            copy.setAttribute("src", url);
            continue;
          }
        } catch (_) {
          /* 退回绝对地址 */
        }
      }
      copy.setAttribute("src", src);
    }
  }

  function sheetText(sheet) {
    try {
      return Array.from(sheet.cssRules, (rule) => rule.cssText).join("\n");
    } catch (_) {
      return null; // 跨源样式表读不到规则
    }
  }

  function freezeStyles(cloned) {
    for (const [live, copy] of pairs(document, cloned, 'link[rel~="stylesheet"]')) {
      const text = live.sheet ? sheetText(live.sheet) : null;
      if (text === null) {
        copy.setAttribute("href", live.href);
        continue;
      }
      const style = document.createElement("style");
      style.textContent = text;
      copy.replaceWith(style);
    }
    // CSS-in-JS 常用 insertRule，规则不在 textContent 里。
    for (const [live, copy] of pairs(document, cloned, "style")) {
      const text = live.sheet ? sheetText(live.sheet) : null;
      if (text !== null) copy.textContent = text;
    }
    const adopted = document.adoptedStyleSheets || [];
    const head = cloned.querySelector("head") || cloned;
    for (const sheet of adopted) {
      const text = sheetText(sheet);
      if (text === null) continue;
      const style = document.createElement("style");
      style.textContent = text;
      head.appendChild(style);
    }
  }

  function snapshot(requestId) {
    try {
      const cloned = document.documentElement.cloneNode(true);
      const blankCanvases = freezeCanvases(cloned);
      freezeForms(cloned);
      freezeImages(cloned);
      freezeStyles(cloned);
      for (const node of cloned.querySelectorAll(`script, noscript, [${INJECTED_ATTR}]`)) node.remove();
      const html = `<!DOCTYPE html>\n${cloned.outerHTML}`;
      if (html.length > SNAPSHOT_MAX_CHARS) {
        post("snapshot-error", { requestId, reason: "too-large" });
        return;
      }
      post("snapshot", {
        requestId,
        html,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        blankCanvases,
      });
    } catch (error) {
      post("snapshot-error", { requestId, reason: String((error && error.message) || error) });
    }
  }

  // ---------- 选区上报 ----------
  function uniqueId(el) {
    try {
      return !!el.id && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1;
    } catch (_) {
      return false;
    }
  }

  // 公共祖先的唯一选择器：路径上遇到唯一 #id 就从它起头，否则从 body 往下拼 tag:nth-of-type(n)。
  function selectorOf(node) {
    let el = node && node.nodeType === Node.ELEMENT_NODE ? node : node && node.parentElement;
    const body = document.body;
    if (!el || !body || !body.contains(el)) return el === document.documentElement ? "html" : "body";
    const parts = [];
    for (; el && el !== body; el = el.parentElement) {
      if (uniqueId(el)) return [`#${CSS.escape(el.id)}`, ...parts].join(" > ");
      let n = 1;
      for (let sib = el.previousElementSibling; sib; sib = sib.previousElementSibling) {
        if (sib.tagName === el.tagName) n += 1;
      }
      parts.unshift(`${el.tagName.toLowerCase()}:nth-of-type(${n})`);
    }
    return ["body", ...parts].join(" > ");
  }

  // 按 UTF-16 截到上限，末尾落在代理对中间时再退一位，不留半个 emoji。
  function clipUnits(value, limit) {
    const out = value.slice(0, limit);
    const last = out.charCodeAt(out.length - 1);
    return out.length < value.length && last >= 0xd800 && last <= 0xdbff ? out.slice(0, -1) : out;
  }

  const selectionRate = { start: 0, count: 0, trailing: 0 };
  function reportSelection() {
    const now = Date.now();
    if (now - selectionRate.start >= SELECTION_RATE_WINDOW_MS) Object.assign(selectionRate, { start: now, count: 0 });
    selectionRate.count += 1;
    if (selectionRate.count > SELECTION_RATE_LIMIT) { // 超限不丢最后一次：窗口末尾补发
      clearTimeout(selectionRate.trailing);
      selectionRate.trailing = setTimeout(reportSelection, selectionRate.start + SELECTION_RATE_WINDOW_MS - now);
      return;
    }
    const sel = window.getSelection();
    const text = sel && !sel.isCollapsed && sel.rangeCount > 0 ? String(sel) : "";
    const scroll = { x: window.scrollX, y: window.scrollY };
    if (!text) return post("selection", { text: "", rect: null, anchorSelector: "", scroll });
    const range = sel.getRangeAt(0);
    const box = range.getBoundingClientRect();
    post("selection", {
      text: clipUnits(text, SELECTION_TEXT_MAX_CHARS),
      rect: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
      anchorSelector: selectorOf(range.commonAncestorContainer).slice(0, SELECTION_SELECTOR_MAX_CHARS),
      scroll,
    });
  }
  const scheduleSelection = () => setTimeout(reportSelection, 0);
  document.addEventListener("pointerup", (event) => {
    if (event.button === PRIMARY_BUTTON) scheduleSelection();
  }, true);
  document.addEventListener("keyup", (event) => {
    const key = String(event.key || "");
    if (key === "Shift" || key.startsWith("Arrow") || event.ctrlKey || event.metaKey) scheduleSelection();
  }, true);

  // ---------- 宿主指令 ----------
  window.addEventListener("message", (event) => {
    if (event.source !== parentWin) return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.channel !== CHANNEL) return;
    if (data.type === "restore-scroll") restoreScroll(Number(data.scrollX), Number(data.scrollY));
    else if (data.type === "snapshot-request") snapshot(String(data.requestId || ""));
  });

  function ready() {
    post("ready", { scrollX: window.scrollX, scrollY: window.scrollY, title: document.title });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready, { once: true });
  else ready();
})();
