// macOS 用户标签写动作的页面侧输入合成（mac 分支 §75，由 webkit.rs include_str! 注入）。
//
// 作为 callAsyncJavaScript 的函数体片段执行（页面 world、WebKit 视为用户手势），这里只声明
// 局部函数，不留全局变量；入口 __stabledgeInput(p) 由 Rust 拼在末尾调用。
// 对应 Windows 上的 Input.dispatchMouseEvent / Input.insertText / Input.dispatchKeyEvent：
// WKWebView 没有 DevTools 协议，只能在页面内派发 DOM 事件，并补上浏览器默认动作
// （聚焦、插入文本、删除、回车提交、Tab 移焦点、方向键移光标 / 滚动）。

const TEXT_INPUT_EXCLUDED = /^(button|submit|reset|checkbox|radio|file|image|range|color|hidden)$/i;
const CLICKABLE_INPUT = /^(button|submit|reset|checkbox|radio|image|file|color)$/i;
const FOCUSABLE =
  'input,textarea,select,button,a[href],area[href],iframe,summary,[tabindex],[contenteditable=""],[contenteditable="true"]';
const MAX_DEPTH = 8;
const SCROLL_LINE = 40;
const SCROLL_PAGE_RATIO = 0.875;
const MOD_ALT = 1;
const MOD_CTRL = 2;
const MOD_META = 4;
const MOD_SHIFT = 8;

function frameDoc(el) {
  if (!el || (el.tagName !== "IFRAME" && el.tagName !== "FRAME")) return null;
  try {
    return el.contentDocument || null;
  } catch (_) {
    return null;
  }
}

// 坐标下最深的元素：穿透开放 shadow root 与同源 iframe（跨源 iframe 只能停在 iframe 元素上）。
function deepAt(x, y) {
  let el = document.elementFromPoint(x, y);
  let ox = 0;
  let oy = 0;
  for (let i = 0; el && i < MAX_DEPTH; i++) {
    if (el.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x - ox, y - oy);
      if (inner && inner !== el) {
        el = inner;
        continue;
      }
    }
    const doc = frameDoc(el);
    if (doc) {
      const r = el.getBoundingClientRect();
      ox += r.left + el.clientLeft;
      oy += r.top + el.clientTop;
      const inner = doc.elementFromPoint(x - ox, y - oy);
      if (inner) {
        el = inner;
        continue;
      }
    }
    break;
  }
  return { el, x: x - ox, y: y - oy };
}

// 当前焦点元素：穿透 shadow root 与同源 iframe。
function activeEl() {
  let a = document.activeElement;
  for (let i = 0; a && i < MAX_DEPTH; i++) {
    if (a.shadowRoot && a.shadowRoot.activeElement) {
      a = a.shadowRoot.activeElement;
      continue;
    }
    const doc = frameDoc(a);
    if (doc && doc.activeElement) {
      a = doc.activeElement;
      continue;
    }
    break;
  }
  return a || document.body || document.documentElement;
}

function winOf(el) {
  return (el && el.ownerDocument && el.ownerDocument.defaultView) || window;
}

function isTextField(el) {
  return (
    !!el &&
    (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !TEXT_INPUT_EXCLUDED.test(el.type || "")))
  );
}

function isEditable(el) {
  return isTextField(el) || !!(el && el.isContentEditable);
}

function exec(el, command, value) {
  try {
    return !!el.ownerDocument.execCommand(command, false, value);
  } catch (_) {
    return false;
  }
}

function selectionOf(el) {
  let s = null;
  let e = null;
  try {
    s = el.selectionStart;
    e = el.selectionEnd;
  } catch (_) {}
  if (s === null || s === undefined) {
    s = el.value.length;
    e = s;
  }
  return [s, e];
}

// 用原生 value setter 改输入框（React 等框架靠它感知变化），再派发 input 事件。
function replaceRange(el, start, end, text, inputType) {
  const win = winOf(el);
  const ctor = el.tagName === "INPUT" ? win.HTMLInputElement : win.HTMLTextAreaElement;
  const desc = Object.getOwnPropertyDescriptor(ctor.prototype, "value");
  const next = el.value.slice(0, start) + text + el.value.slice(end);
  if (desc && desc.set) desc.set.call(el, next);
  else el.value = next;
  const caret = start + text.length;
  try {
    el.setSelectionRange(caret, caret);
  } catch (_) {}
  const Input = win.InputEvent || win.Event;
  el.dispatchEvent(
    new Input("input", { bubbles: true, composed: true, inputType, data: text || null })
  );
  return true;
}

// 在焦点处插入文本（Input.insertText 的对应物）：优先 execCommand（带完整编辑语义与撤销栈），
// 输入框没生效时退回原生 setter；contenteditable 没生效时退回 Range 插入。
function insertText(text) {
  const el = activeEl();
  if (!el) return false;
  if (isTextField(el)) {
    const before = el.value;
    if (exec(el, "insertText", text) && (el.value !== before || text === "")) return true;
    const [s, e] = selectionOf(el);
    return replaceRange(el, s, e, text, "insertText");
  }
  if (exec(el, "insertText", text)) return true;
  if (el.isContentEditable) {
    const sel = winOf(el).getSelection();
    if (sel && sel.rangeCount) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const node = el.ownerDocument.createTextNode(text);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      const Input = winOf(el).InputEvent || winOf(el).Event;
      el.dispatchEvent(new Input("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
      return true;
    }
  }
  return false;
}

function deleteChar(el, forward) {
  if (exec(el, forward ? "forwardDelete" : "delete")) return true;
  if (!isTextField(el)) return false;
  let [s, e] = selectionOf(el);
  if (s === e) {
    if (forward) e = Math.min(el.value.length, e + 1);
    else s = Math.max(0, s - 1);
  }
  if (s === e) return false;
  return replaceRange(el, s, e, "", forward ? "deleteContentForward" : "deleteContentBackward");
}

// ---------- 鼠标 ----------

function mouseInit(win, hit, extra) {
  return Object.assign(
    {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: hit.x,
      clientY: hit.y,
      screenX: hit.x + (win.screenX || 0),
      screenY: hit.y + (win.screenY || 0),
      button: 0,
      buttons: 0,
      detail: 1,
    },
    extra
  );
}

const POINTER = { pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1 };

function focusForClick(el, hit) {
  const target = el.closest ? el.closest(FOCUSABLE) : null;
  const doc = el.ownerDocument;
  if (target && typeof target.focus === "function") {
    target.focus({ preventScroll: true });
    if (target.isContentEditable && doc.caretRangeFromPoint) {
      const range = doc.caretRangeFromPoint(hit.x, hit.y);
      const sel = winOf(el).getSelection();
      if (range && sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  } else {
    const a = doc.activeElement;
    if (a && a !== doc.body && typeof a.blur === "function") a.blur();
  }
}

function mouse(p) {
  const hit = deepAt(p.x, p.y);
  const el = hit.el;
  if (!el) return { dispatched: false };
  const win = winOf(el);
  const P = win.PointerEvent || win.MouseEvent;
  const M = win.MouseEvent;
  const fire = (Ctor, type, extra) => el.dispatchEvent(new Ctor(type, mouseInit(win, hit, extra)));
  if (p.kind === "mouseMoved") {
    fire(P, "pointerover", POINTER);
    fire(P, "pointerenter", Object.assign({ bubbles: false }, POINTER));
    fire(M, "mouseover", {});
    fire(M, "mouseenter", { bubbles: false });
    fire(P, "pointermove", POINTER);
    fire(M, "mousemove", {});
  } else if (p.kind === "mousePressed") {
    const pressed = Object.assign({ buttons: 1, pressure: 0.5 }, POINTER);
    // pointerdown 被取消时按规范不发兼容的 mousedown，也不做默认聚焦。
    if (fire(P, "pointerdown", pressed) && fire(M, "mousedown", { buttons: 1 })) focusForClick(el, hit);
  } else if (p.kind === "mouseReleased") {
    fire(P, "pointerup", POINTER);
    fire(M, "mouseup", {});
    // 合成的 click 事件同样触发链接跳转、按钮提交、复选框切换等激活行为。
    fire(M, "click", {});
  }
  return { dispatched: true, tag: el.tagName };
}

// ---------- 键盘 ----------

function keyEvent(win, type, p, extra) {
  const ev = new win.KeyboardEvent(
    type,
    Object.assign(
      {
        key: p.key,
        code: p.code,
        keyCode: p.vk,
        which: p.vk,
        bubbles: true,
        cancelable: true,
        composed: true,
        view: win,
        altKey: !!(p.modifiers & MOD_ALT),
        ctrlKey: !!(p.modifiers & MOD_CTRL),
        metaKey: !!(p.modifiers & MOD_META),
        shiftKey: !!(p.modifiers & MOD_SHIFT),
      },
      extra
    )
  );
  // 老站点只认 keyCode / which；初始化字典不支持这两个字段时补上只读属性。
  const code = extra && extra.charCode ? extra.charCode : p.vk;
  for (const name of ["keyCode", "which"]) {
    if (ev[name] !== code) {
      try {
        Object.defineProperty(ev, name, { get: () => code });
      } catch (_) {}
    }
  }
  return ev;
}

function isActivatable(el) {
  return (
    el.tagName === "A" ||
    el.tagName === "BUTTON" ||
    el.tagName === "SUMMARY" ||
    (el.tagName === "INPUT" && CLICKABLE_INPUT.test(el.type || "")) ||
    el.getAttribute("role") === "button" ||
    el.getAttribute("role") === "link"
  );
}

function submitForm(el) {
  const form = el.form;
  if (!form) return "none";
  const submitter = form.querySelector(
    'button[type="submit"],button:not([type]),input[type="submit"],input[type="image"]'
  );
  if (submitter && !submitter.disabled) submitter.click();
  else if (typeof form.requestSubmit === "function") form.requestSubmit();
  else form.submit();
  return "submit";
}

function moveFocus(el, backward) {
  const doc = el.ownerDocument;
  const all = Array.from(doc.querySelectorAll(FOCUSABLE)).filter(
    (e) =>
      e.tabIndex >= 0 &&
      !e.disabled &&
      e.type !== "hidden" &&
      (e.offsetWidth || e.offsetHeight || e.getClientRects().length)
  );
  if (!all.length) return "none";
  const i = all.indexOf(el);
  const next = i < 0 ? all[backward ? all.length - 1 : 0] : all[(i + (backward ? -1 : 1) + all.length) % all.length];
  next.focus();
  return "focus";
}

const CARET_MOVES = {
  ArrowLeft: ["backward", "character"],
  ArrowRight: ["forward", "character"],
  ArrowUp: ["backward", "line"],
  ArrowDown: ["forward", "line"],
  Home: ["backward", "lineboundary"],
  End: ["forward", "lineboundary"],
};

function moveCaret(el, key) {
  if (isTextField(el)) {
    const [s, e] = selectionOf(el);
    const len = el.value.length;
    let pos = s;
    if (key === "ArrowLeft") pos = s === e ? Math.max(0, s - 1) : s;
    else if (key === "ArrowRight") pos = s === e ? Math.min(len, e + 1) : e;
    else if (key === "Home" || key === "ArrowUp") pos = 0;
    else if (key === "End" || key === "ArrowDown") pos = len;
    try {
      el.setSelectionRange(pos, pos);
    } catch (_) {}
    return "caret";
  }
  const sel = winOf(el).getSelection();
  const move = CARET_MOVES[key];
  if (sel && move && typeof sel.modify === "function") {
    sel.modify("move", move[0], move[1]);
    return "caret";
  }
  return "none";
}

function scrollFor(el, key) {
  const win = winOf(el);
  const page = win.innerHeight * SCROLL_PAGE_RATIO;
  const by = {
    ArrowUp: [0, -SCROLL_LINE],
    ArrowDown: [0, SCROLL_LINE],
    ArrowLeft: [-SCROLL_LINE, 0],
    ArrowRight: [SCROLL_LINE, 0],
    PageUp: [0, -page],
    PageDown: [0, page],
    " ": [0, page],
  }[key];
  if (by) {
    win.scrollBy(by[0], by[1]);
    return "scroll";
  }
  if (key === "Home") {
    win.scrollTo(win.scrollX, 0);
    return "scroll";
  }
  if (key === "End") {
    win.scrollTo(win.scrollX, win.document.documentElement.scrollHeight);
    return "scroll";
  }
  return "none";
}

// keydown / keypress 没被页面取消时补上浏览器的默认动作。
function keyDefault(el, p) {
  const editable = isEditable(el);
  const shift = !!(p.modifiers & MOD_SHIFT);
  switch (p.key) {
    case "Enter":
      if (el.tagName === "TEXTAREA") return insertText("\n") ? "insert" : "none";
      if (el.isContentEditable) return exec(el, "insertParagraph") || insertText("\n") ? "insert" : "none";
      if (el.tagName === "INPUT" && isTextField(el)) return submitForm(el);
      if (isActivatable(el)) {
        el.click();
        return "click";
      }
      return "none";
    case "Backspace":
      return editable && deleteChar(el, false) ? "delete" : "none";
    case "Delete":
      return editable && deleteChar(el, true) ? "delete" : "none";
    case "Tab":
      return moveFocus(el, shift);
    case "Escape":
      return "none";
    case "PageUp":
    case "PageDown":
      return scrollFor(el, p.key);
    default:
      break;
  }
  if (CARET_MOVES[p.key]) return editable ? moveCaret(el, p.key) : scrollFor(el, p.key);
  if (p.key === " " && !editable) {
    if (isActivatable(el)) {
      el.click();
      return "click";
    }
    return scrollFor(el, p.key);
  }
  if (p.text && editable) return insertText(p.text) ? "insert" : "none";
  return "none";
}

function key(p) {
  const el = activeEl();
  const win = winOf(el);
  if (p.type === "keyUp") {
    el.dispatchEvent(keyEvent(win, "keyup", p));
    return { prevented: false };
  }
  if (!el.dispatchEvent(keyEvent(win, "keydown", p))) return { prevented: true };
  if (p.text) {
    const charCode = p.text.charCodeAt(0);
    if (!el.dispatchEvent(keyEvent(win, "keypress", p, { charCode }))) return { prevented: true };
  }
  return { prevented: false, action: keyDefault(el, p) };
}

function __stabledgeInput(p) {
  if (p.op === "mouse") return mouse(p);
  if (p.op === "key") return key(p);
  if (p.op === "insert") return { inserted: insertText(p.text) };
  throw new Error("unknown input op: " + p.op);
}
