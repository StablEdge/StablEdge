/* 电脑控制编排：状态机 + 覆盖层 + 宿主暂停标志文件。
 * - 门控：每次 pc.* 调用先过 begin()；暂停/中止时直接返回拒绝结果，不碰宿主。
 * - 调用途中：覆盖层的点击/快捷键事件在 Node 事件循环里到达（Worker 正在 await 宿主），立即写标志文件；
 *   宿主在每个输入事件之间检查它（PcHalt.CheckHalt / Assert-NotHalted），抛 USER_PAUSED / USER_STOPPED。
 * - 不存在任何 Worker 主动调宿主的路径：控制条点击只改 Worker 内存状态和标志文件。
 * - 覆盖会话：进入时 view 带 enter（淡入 + 边框扫开），退出时发 idle view（EXIT_FADE_MS 淡出），换轮先退再进。 */
import {
  STATUS, VIEW, STOP_REASON, BAR_ACTION, HOTKEY_ACTION, HOTKEYS, HALT_CODES, CODE_FAILSAFE, TICK_MS,
  CODE_CONTROL_BAR_PROTECTED, MSG_BAR_PROTECTED, MSG_HOTKEY_PROTECTED, KEY_ALIASES,
  UIA_PROBE_TIMEOUT_MS, TEXT,
} from "./overlay-constants.mjs";
import { SESSION_IDLE_EXIT_MS, SESSION_EXIT, FOLLOW_CONFIG } from "./overlay-session-constants.mjs";
import { createControlState, shortOp } from "./control-state.mjs";
import { describe, pointsOf, resultBox } from "./target-label.mjs";
import { buildView } from "./overlay-view.mjs";
import { OVERLAY_STYLE } from "./overlay-style.mjs";
import { MSG, EV } from "./overlay-client.mjs";
import { HOST_RESUME_CARD, RESUMED_BY } from "./control-constants.mjs";
import { PAUSE_LOG_PREFIX, PAUSE_LOG_EVENT } from "./pause-constants.mjs";

/* 宿主或门控给出的暂停/中止：携带完整的拒绝结果，handleInvoke 以 output 原样返回 */
export class HaltError extends Error {
  constructor(result) { super(`${result.code}: ${result.message}`); this.code = result.code; this.halt = result; }
}

const normKey = (k) => { const s = String(k).toLowerCase(); return KEY_ALIASES[s] || s; };
const sameKeys = (a, b) => a.length === b.length && a.every((k) => b.includes(k));

/* 只读：截图/取色前需要把覆盖层藏起来（WDA 排除不可用时） */
const CAPTURE_OPS = new Set(["screenshot", "pixel"]);

/* deps: {now, overlay, haltFile:{set(code), clear()}, timers:{setInterval, clearInterval, setTimeout, clearTimeout}, makeError, log} */
/* hostResumeCard：宿主「继续」卡片是否上线（默认 HOST_RESUME_CARD，单测可注入）；newToken 仅供单测注入 */
export function createControl({ now = Date.now, overlay, haltFile, timers = globalThis, makeError, onResume,
                                hostResumeCard = HOST_RESUME_CARD, newToken, log = () => {} } = {}) {
  const state = createControlState({ now, newToken, onResume: (at) => { notifyResume(at); onResume?.(at); } });
  let what = "";
  let anchor = null;
  let ticker = null;
  let flagged = null;
  let stepOp = null;            // 最近一次放行给宿主的宿主 op（时间线里记「宿主拒绝了哪个操作」）
  const resumeHooks = [];
  const changeHooks = [];       // 状态变化后调用（挂起等待据此结束：继续 / 中止）
  const turnEndHooks = [];
  const sleepers = new Set();   // 可唤醒等待：暂停 / 中止一到就结束
  /* 暂停时间线：只记时刻与操作名（状态码 / pc 方法名 / 按钮动作），不记目标内容 */
  const timeline = (ev, name) => log(PAUSE_LOG_PREFIX, `t=${now()}`, ev, String(name ?? ""));
  haltFile.clear();   // 上一个同 pid Worker 异常退出留下的标志不能挡住新会话

  /* 将来插件能主动通知宿主时在这里挂实现；现在只记录，「继续」走退化方案 */
  function notifyResume(at) { for (const fn of resumeHooks) fn(at); }

  function syncHalt() {
    const r = state.haltResult();
    if (r) haltFile.set(r.code); else haltFile.clear();
    const code = r?.code ?? null;
    if (code !== flagged) { flagged = code; if (code) timeline(PAUSE_LOG_EVENT.FLAG, code); }
    if (r) wakeSleepers(r);
    for (const fn of changeHooks) fn();
  }

  function wakeSleepers(halt) {
    for (const s of [...sleepers]) { sleepers.delete(s); waitTimers().clearTimeout(s.timer); timeline(PAUSE_LOG_EVENT.WOKE, halt.code); s.reject(new HaltError(halt)); }
  }

  /* 可唤醒等待（pc.wait、batch 的 wait_ms、scroll_until 的稳定等待）：ms 到期 resolve；
   * 开始时已暂停 / 中止，或等待中暂停 / 中止（含 FAILSAFE）→ 立即以 HaltError reject */
  // 单测注入的 timers 可能只模拟 setInterval（ticker），等待用它自己的 setTimeout，没有就用真实计时器
  const waitTimers = () => (typeof timers.setTimeout === "function" ? timers : globalThis);

  function wait(ms) {
    const halt = state.checkHalt();
    if (halt) return Promise.reject(Object.assign(new HaltError(halt), { gate: true }));   // 等待还没开始
    return new Promise((resolve, reject) => {
      const s = { reject };
      s.timer = waitTimers().setTimeout(() => { sleepers.delete(s); resolve(); }, Math.max(0, ms));
      sleepers.add(s);
    });
  }

  function render(enter = false) {
    overlay?.send(buildView({ view: state.view(), step: state.step, what, manual: state.manualRelease(), anchor,
                              hotkeys: overlay?.info?.hotkeys, enter, card: cardLive(), resumedBy: state.resumedBy,
                              holding: state.holding > 0, live: hostResumeCard && !state.tokenIssued && !state.parked }));
  }

  /* 换轮时旧会话先退出：单独发一条 idle view，再由调用方画新会话 */
  function renderExit() { overlay?.send(buildView({ view: VIEW.IDLE, hotkeys: overlay?.info?.hotkeys })); }

  function ensureTicker() {
    if (ticker) return;
    ticker = timers.setInterval(() => {
      const changed = state.tick();
      if (changed) { syncHalt(); render(); }
      if (state.status === STATUS.IDLE) { timers.clearInterval(ticker); ticker = null; }
    }, TICK_MS);
    ticker?.unref?.();
  }

  function apply(fn) {
    const changed = fn();
    if (changed) { syncHalt(); render(); ensureTicker(); }
    return changed;
  }

  function onEvent(m) {
    if (m.ev === EV.BAR) { state.setBarRect(m.rect ?? null); return; }
    // 覆盖层进程退出：会话一并收掉（不重画，重画会把覆盖层进程拉起来），下一次 pc.* 重新进入
    if (m.ev === EV.GONE) { state.dropSession(SESSION_EXIT.OVERLAY_GONE); return; }
    // 热键注册结果回报后重画：注册失败的快捷键不再显示 kbd，tooltip 提示直接点按钮
    if (m.ev === EV.HOTKEYS) { if (state.status !== STATUS.IDLE) render(); return; }
    const act = m.ev === EV.HOTKEY ? m.action : m.ev === EV.CLICK ? m.action : null;
    if (act) timeline(PAUSE_LOG_EVENT.EVENT, `${m.ev}:${act}`);
    switch (act) {
      case BAR_ACTION.PAUSE: apply(state.pause); break;
      case BAR_ACTION.RESUME: barResume(); break;
      case BAR_ACTION.STOP: case BAR_ACTION.END: apply(() => state.stop(m.ev === EV.HOTKEY ? STOP_REASON.HOTKEY : STOP_REASON.USER)); break;
      case BAR_ACTION.RELEASE: apply(state.release); break;
      case HOTKEY_ACTION.TOGGLE: if (state.status === STATUS.PAUSED) barResume(); else apply(state.toggle); break;
      default: break;
    }
  }

  /* 宿主卡片只在带 token 的 USER_PAUSED 已交回 Agent 之后生效（之前对话里没有卡片） */
  const cardLive = () => hostResumeCard && state.tokenIssued;

  /* 控制条「继续」/ 快捷键：卡片生效后不清暂停，只重画提示回对话里点「继续」；否则直接继续：
   * Agent 没收到过暂停结果且本轮未结束 → LIVE（「Agent 会接着做」，挂起的调用随之继续）；其余 → BAR（提示去对话里发消息）。
   * 卡片未上线的旧宿主不发 turn_end、无从得知本轮是否已结束，只有确实有调用在挂起时才算 LIVE */
  function barResume() {
    if (cardLive()) { if (state.status === STATUS.PAUSED) render(); return; }
    const live = !state.tokenIssued && !state.parked && (hostResumeCard || state.holding > 0);
    const by = !live ? RESUMED_BY.BAR : state.holding > 0 ? RESUMED_BY.REDO : RESUMED_BY.LIVE;
    apply(() => state.resume(by));
  }

  /* 带 token 的 USER_PAUSED 已交回 Agent：之后卡片开关生效（卡片上线时重画成只留「结束」） */
  function markIssued(token) {
    if (state.markIssued(token) && hostResumeCard) render();
  }

  /* control.turn_end（宿主）：同步、只动内存和覆盖层管道，不等任何 IO */
  function turnEnd(context) {
    for (const fn of turnEndHooks) fn(context);   // 本轮的挂起调用先作废
    const r = state.turnEnd(context);
    if (r.ended) render();
    return r;
  }

  /* control.resume（宿主）：成功返回 {step, action}，清暂停标志并显示「已继续」后淡出；失败 null */
  function hostResume(token, context) {
    let at = null;
    // 过期也会改状态（回到空闲、撤掉控制条），所以按前后状态是否变化决定要不要重画
    apply(() => { const before = state.status; at = state.hostResume(token, context); return state.status !== before; });
    return at;
  }

  function protect(op, input) {
    for (const [x, y] of pointsOf(op, input)) {
      if (state.isProtected(x, y)) throw makeError(CODE_CONTROL_BAR_PROTECTED, MSG_BAR_PROTECTED);
    }
    if (op === "hotkey" && Array.isArray(input?.keys)) {
      const keys = input.keys.map(normKey);
      if (HOTKEYS.some((h) => sameKeys(h.keys, keys))) throw makeError(CODE_CONTROL_BAR_PROTECTED, MSG_HOTKEY_PROTECTED);
    }
  }

  /* 顶层 pc.* 调用开始：返回拒绝结果（不执行）或 null */
  function begin(context, operation, input) {
    const op = shortOp(operation);
    const d = describe(op, input);
    const r = state.beginCall(context, operation, d.target);
    if (r.halt) { syncHalt(); render(); ensureTicker(); return r.halt; }
    syncHalt();
    what = d.what; if (d.point) anchor = d.point;
    if (r.exited) renderExit();
    render(r.entered); ensureTicker();
    return null;
  }

  /* pc.release：只结束本轮的覆盖会话，不发任何输入、不动暂停 / 中止标志；任何状态都返回 ok */
  function release(context) {
    const r = state.endSession(context);
    if (r.ended) render();
    return { ok: true, released: r.ended, ...(r.skipped ? { skipped: r.skipped } : {}), status: state.status };
  }

  /* 每次真正发宿主调用前（含 batch 每一步、scroll_until 每一步）：门控 + 禁点区 + 覆盖层提示 */
  async function beforeStep(operation, input) {
    const halt = state.checkHalt();
    // gate：这一步在门控处被拒，没有发给宿主（pc-ops.mjs 据此判断 step_state）
    if (halt) { timeline(PAUSE_LOG_EVENT.GATE, operation); throw Object.assign(new HaltError(halt), { gate: true }); }
    const op = shortOp(operation);
    stepOp = op;
    protect(op, input);
    const d = describe(op, input);
    // batch / scroll_until 的内部步骤也刷新控制条上的动作文案
    if (d.what !== what) { what = d.what; if (d.point) anchor = d.point; render(); }
    if (d.point) {
      anchor = d.point;
      overlay?.send({ t: MSG.POINT, x: d.point[0], y: d.point[1], label: d.fallback, verb: d.verb, sep: TEXT.SEP,
                      click: op === "click" || op === "drag",
                      probe: op === "click" || op === "drag" || op === "move", probe_ms: UIA_PROBE_TIMEOUT_MS });
    }
    if (CAPTURE_OPS.has(op) && overlay && overlay.info.ready && !overlay.info.affinity) await overlay.capture(true);
  }

  async function afterStep(operation, result) {
    const op = shortOp(operation);
    if (CAPTURE_OPS.has(op) && overlay && overlay.info.ready && !overlay.info.affinity) await overlay.capture(false);
    const box = resultBox(result);
    if (box && op.startsWith("ui_")) {
      const name = result?.element?.name ?? result?.name ?? "";
      overlay?.send({ t: MSG.BOX, box, label: describe(op, { name }).what });
    }
  }

  /* 宿主报错归一：宿主抛的 USER_PAUSED/USER_STOPPED → 当前状态的拒绝结果；FAILSAFE 等同中止 */
  function mapError(e) {
    if (e instanceof HaltError) return e;
    if (e?.code === CODE_FAILSAFE) {
      apply(() => state.stop(STOP_REASON.FAILSAFE));
      const halt = state.haltResult();
      return halt ? new HaltError({ ...halt, detail: e.message }) : e;
    }
    if (HALT_CODES.includes(e?.code)) {
      timeline(PAUSE_LOG_EVENT.HOST, `${stepOp}:${e.code}`);
      const halt = state.haltResult();
      if (halt) return new HaltError(halt);
    }
    return e;
  }

  /* 调用结束：没有在途调用时控制条切到等待态（「思考下一步…」），会话保持 */
  function end() {
    state.endCall();
    if (state.view() === VIEW.WAITING) render();
    ensureTicker();
  }

  function status() {
    return { status: state.status, step: state.step, last: state.last, session_idle_exit_ms: SESSION_IDLE_EXIT_MS,
             session: state.session, last_exit: state.lastExit, overlay: overlay ? { ...overlay.info } : null };
  }

  function initMessage() { return { style: OVERLAY_STYLE, hotkeys: HOTKEYS, follow: FOLLOW_CONFIG }; }

  return {
    begin, beforeStep, afterStep, mapError, end, release, onEvent, status, initMessage, state, wait,
    turnEnd, hostResume, pauseState: (token) => state.pauseState(token), markIssued,
    onResumeHook: (fn) => resumeHooks.push(fn), notifyResume, onChange: (fn) => changeHooks.push(fn),
    onTurnEnd: (fn) => turnEndHooks.push(fn), refresh: () => { if (state.status === STATUS.PAUSED) render(); },
    dispose: () => {
      state.dropSession(SESSION_EXIT.DISPOSE);
      if (ticker) timers.clearInterval(ticker); ticker = null; haltFile.clear();
    },
  };
}

export { VIEW };
