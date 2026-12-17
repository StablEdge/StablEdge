/* 状态 → 覆盖层 view 消息（纯函数）。覆盖层只按消息画图，不知道状态机。 */
import {
  VIEW, TEXT, BAR_ACTION, BUTTON_STYLE, BUTTON_ICON, HOTKEYS, HOTKEY_ACTION, MSG_HOTKEY_UNAVAILABLE,
  STOP_FADE_DELAY_MS, STOP_FADE_MS, STOP_FLASH_MS, RESUME_NOTICE_MS, stepText,
} from "./overlay-constants.mjs";
import { ENTER_FADE_MS, EDGE_SWEEP_MS, EXIT_FADE_MS } from "./overlay-session-constants.mjs";
import { OVERLAY_STYLE } from "./overlay-style.mjs";
import { CARD_TEXT, RESUMED_BY } from "./control-constants.mjs";

export const EDGE = Object.freeze({ RUN: "run", PAUSED: "paused", STOP: "stop", NONE: "none" });
export const DOT = Object.freeze({ PING: "ping", RING: "ring", STOP: "stop", SOLID: "solid" });
export const CURSOR = Object.freeze({ RUN: "run", DIM: "dim", STOP: "stop", NONE: "none" });

/* hotkey：该按钮对应的全局快捷键（HOTKEY_ACTION）；showKbd：是否在按钮上显示 kbd 提示（样式稿只有运行态显示） */
const btn = (action, label, style, icon, hotkey = null, showKbd = false) => ({ action, label, style, icon, hotkey, showKbd });

const BTN_PAUSE = btn(BAR_ACTION.PAUSE, TEXT.PAUSE, BUTTON_STYLE.PLAIN, BUTTON_ICON.PAUSE, HOTKEY_ACTION.TOGGLE, true);
const BTN_STOP = btn(BAR_ACTION.STOP, TEXT.STOP, BUTTON_STYLE.STOP, BUTTON_ICON.STOP, HOTKEY_ACTION.STOP, true);
const BTN_RESUME = btn(BAR_ACTION.RESUME, TEXT.RESUME, BUTTON_STYLE.GO, BUTTON_ICON.PLAY, HOTKEY_ACTION.TOGGLE);
const BTN_END = btn(BAR_ACTION.END, TEXT.END, BUTTON_STYLE.PLAIN, BUTTON_ICON.STOP, HOTKEY_ACTION.STOP);
const BTN_RELEASE = btn(BAR_ACTION.RELEASE, TEXT.RELEASE, BUTTON_STYLE.GO, BUTTON_ICON.NONE);

/* 热键注册结果 → 按钮：注册成功（或还没回报）时 tooltip 是快捷键，运行态显示 kbd；
 * 失败时不显示 kbd，tooltip 改成 MSG_HOTKEY_UNAVAILABLE */
export function hotkeyAvailable(hotkeys, action) {
  const r = Array.isArray(hotkeys) ? hotkeys.find((h) => h?.action === action) : null;
  return r ? r.ok !== false : true;
}

function decorate(b, hotkeys) {
  const out = { action: b.action, label: b.label, style: b.style, icon: b.icon };
  if (!b.hotkey) return out;
  const hk = HOTKEYS.find((h) => h.action === b.hotkey);
  if (!hotkeyAvailable(hotkeys, b.hotkey)) return { ...out, tip: MSG_HOTKEY_UNAVAILABLE };
  return { ...out, tip: hk.label, ...(b.showKbd ? { kbd: hk.label } : {}) };
}

const NO_FADE = null;

/* 光标跟随层只在会话进行中（运行 / 等待）显示；暂停、中止、空闲都隐藏 */
const FOLLOW_VIEWS = new Set([VIEW.RUNNING, VIEW.WAITING]);

/* 暂停态控制条：宿主卡片生效（card：卡片已上线且带 token 的 USER_PAUSED 已交回 Agent）后只留「结束」
 * 并提示回对话里点「继续」；否则保留控制条上的「继续」 */
const pausedButtons = (card) => (card ? [BTN_END] : [BTN_RESUME, BTN_END]);

/* {view, step, what, manual, anchor, hotkeys, enter, card, resumedBy, holding, live} → 覆盖层 view 消息；hotkeys 是覆盖层回报的注册结果；
 * enter = 本条是进入会话后的第一条：边框与控制条淡入 ENTER_FADE_MS，边框从四角扫开 EDGE_SWEEP_MS */
export function buildView(args) {
  const v = viewBody(args);
  const enter = args.enter && FOLLOW_VIEWS.has(v.view) ? { fade_ms: ENTER_FADE_MS, sweep_ms: EDGE_SWEEP_MS } : null;
  return { ...v, enter, follow: FOLLOW_VIEWS.has(v.view), buttons: v.buttons.map((b) => decorate(b, args.hotkeys)) };
}

/* 「已继续」副标题：Agent 会在同一轮里接着做（卡片继续 / 挂起中控制条继续），或需要用户去对话里发消息 */
const LIVE_RESUME = new Set([RESUMED_BY.HOST, RESUMED_BY.LIVE]);
function resumedSub(resumedBy) {
  if (resumedBy === RESUMED_BY.REDO) return CARD_TEXT.RESUMED_REDO_SUB;
  return LIVE_RESUME.has(resumedBy) ? CARD_TEXT.RESUMED_SUB : TEXT.RESUMED_SUB;
}

/* live：卡片已上线但 Agent 还没收到暂停结果（控制条「继续」后 Agent 在同一轮里接着做） */
function pausedSub(card, holding, live) {
  if (card) return CARD_TEXT.PAUSED_HINT;
  if (holding) return TEXT.HOLD_SUB;
  return live ? TEXT.PAUSED_LIVE_SUB : TEXT.PAUSED_SUB;
}

function viewBody({ view, step = 0, what = "", manual = false, anchor = null, card = false, resumedBy = null, holding = false, live = false }) {
  const base = { t: "view", view, anchor };
  switch (view) {
    case VIEW.RUNNING:
      return { ...base, edge: EDGE.RUN, dot: DOT.PING, title: TEXT.RUNNING_TITLE, sub: stepText(step, what),
               buttons: [BTN_PAUSE, BTN_STOP], cursor: CURSOR.RUN, cursor_label: TEXT.CURSOR_RUNNING, fade: NO_FADE };
    case VIEW.WAITING:   // 两次调用之间：会话保持，边框照常呼吸
      return { ...base, edge: EDGE.RUN, dot: DOT.PING, title: TEXT.RUNNING_TITLE, sub: TEXT.WAITING_SUB,
               buttons: [BTN_PAUSE, BTN_STOP], cursor: CURSOR.RUN, cursor_label: TEXT.CURSOR_RUNNING, fade: NO_FADE };
    case VIEW.PAUSED:
      return { ...base, edge: EDGE.PAUSED, dot: DOT.RING, title: TEXT.PAUSED_TITLE, sub: pausedSub(card, holding, live),
               buttons: pausedButtons(card), cursor: CURSOR.DIM, cursor_label: TEXT.CURSOR_PAUSED, fade: NO_FADE };
    /* 暂停中本轮已结束（只有新宿主会发 control.turn_end）：边框、Agent 光标、光标跟随都收掉。
     * 对话里有卡片（card）时控制条只留「结束」和「请回到对话里点『继续』」；
     * Agent 没收到过暂停结果（没有卡片）时保留「继续」，点了提示去对话里发消息 */
    case VIEW.PARKED:
      return { ...base, edge: EDGE.NONE, dot: DOT.RING, title: TEXT.PAUSED_TITLE, sub: card ? CARD_TEXT.PAUSED_HINT : TEXT.PARKED_SUB,
               buttons: pausedButtons(card), cursor: CURSOR.NONE, cursor_label: "", fade: NO_FADE, exit_ms: EXIT_FADE_MS };
    case VIEW.STOPPED:
      return { ...base, edge: EDGE.STOP, edge_flash_ms: STOP_FLASH_MS, dot: DOT.STOP, title: TEXT.STOPPED_TITLE,
               sub: manual ? TEXT.STOPPED_MANUAL_SUB : TEXT.STOPPED_SUB, buttons: manual ? [BTN_RELEASE] : [],
               cursor: CURSOR.STOP, cursor_label: TEXT.CURSOR_STOPPED,
               fade: manual ? NO_FADE : { delay_ms: STOP_FADE_DELAY_MS, ms: STOP_FADE_MS } };
    case VIEW.RESUMED:
      return { ...base, edge: EDGE.NONE, dot: DOT.SOLID, title: TEXT.RESUMED_TITLE,
               sub: resumedSub(resumedBy), buttons: [],
               cursor: CURSOR.NONE, cursor_label: "", fade: { delay_ms: RESUME_NOTICE_MS, ms: OVERLAY_STYLE.fade_ms } };
    default:   // 退出会话：边框、控制条、光标跟随层一起淡出 EXIT_FADE_MS
      return { ...base, view: VIEW.IDLE, edge: EDGE.NONE, dot: DOT.SOLID, title: "", sub: "", buttons: [],
               cursor: CURSOR.NONE, cursor_label: "", fade: { delay_ms: 0, ms: EXIT_FADE_MS }, exit_ms: EXIT_FADE_MS };
  }
}

/* 覆盖层管道按 ASCII 传输：非 ASCII 字符一律写成 \uXXXX（.ps1/.cs 保持纯 ASCII，不依赖控制台编码） */
export function asciiJson(msg) {
  return JSON.stringify(msg).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
