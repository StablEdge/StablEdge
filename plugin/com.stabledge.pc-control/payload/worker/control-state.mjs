/* 电脑控制状态机（纯逻辑，时钟注入）：idle / running / paused / stopped。
 * - 轮次键 = (context.thread_id, context.stream_id)；Agent 每发起一轮 stream_id 都会换新。
 *   「第 N 步」按轮计数：同一轮内每次放行的 pc.* 调用加 1，换轮归零（被暂停/中止拒绝的调用不计步）。
 * - 中止只对本轮生效：轮次键变了就自动解除。两个字段为 null（定时任务、顶栏发起）时无法判断换轮，
 *   退回「控制条手动解除 + STOP_IDLE_RELEASE_MS 无调用自动解除」。
 * - 暂停不随换轮解除：只有用户点「继续」（或快捷键）才回到 running；「结束」等同中止。
 * - 状态只在 Worker 内存里，控制条点击经覆盖层进程 → Worker 进入这里，绝不主动调宿主。
 * - 覆盖会话：某轮第一次放行的 pc.* 调用时进入，之后一直保持（两次调用之间是等待态）。退出：pc.release（endSession）、
 *   中止 / 结束 / FAILSAFE、换轮（先退再进）、SESSION_IDLE_EXIT_MS 兜底、Worker 退出 / 覆盖层进程退出。
 *   暂停态例外：控制条保留到用户点「继续」或「结束」，不受兜底计时和 pc.release 影响；会话不碰暂停 / 中止标志。
 * - 暂停令牌：每次进入暂停生成新值，绑定当时的 thread_id；「结束」/ 继续成功 / 超过 RESUME_TOKEN_TTL_MS / Worker 退出即失效。
 *   宿主 control.turn_end 在暂停时只收边框和光标跟随（parked），控制条与令牌保留。 */
import {
  STATUS, VIEW, RELEASE, STOP_REASON,
  CODE_USER_PAUSED, CODE_USER_STOPPED, MSG_USER_PAUSED, MSG_USER_STOPPED,
  STOP_IDLE_RELEASE_MS, NULL_TURN_GAP_MS, BAR_PROTECT_MARGIN_PX, RESUME_NOTICE_MS,
} from "./overlay-constants.mjs";
import { SESSION_IDLE_EXIT_MS, SESSION_EXIT, RELEASE_SKIP } from "./overlay-session-constants.mjs";
import { CONTROL_STATE, RESUMED_BY, RESUME_TOKEN_TTL_MS, TURN_END_SKIP } from "./control-constants.mjs";
import { newResumeToken, tokenEquals } from "./resume-token.mjs";

const NO_STEP = Object.freeze({ step: 0, op: null, method: null });
const threadOf = (context) => (typeof context?.thread_id === "string" && context.thread_id ? context.thread_id : null);

/* thread_id 与 stream_id 都是非空字符串才构成轮次键，否则 null（退回手动/超时解除） */
export function turnKey(context) {
  const t = context?.thread_id;
  const s = context?.stream_id;
  if (typeof t !== "string" || !t || typeof s !== "string" || !s) return null;
  return JSON.stringify([t, s]);
}

/* pc.click → click；batch 内步骤也按短名记录，与样式稿 paused_at.op 一致 */
export function shortOp(operation) {
  return typeof operation === "string" && operation.startsWith("pc.") ? operation.slice(3) : String(operation ?? "");
}

export function createControlState({ now = Date.now, onResume = () => {}, newToken = newResumeToken } = {}) {
  const s = {
    status: STATUS.IDLE,
    turn: null,          // 最近一次调用的轮次键
    hasTurn: false,      // 是否已经见过调用（区分「从未调用」和「轮次键为 null」）
    step: 0,
    last: NO_STEP,       // 最近一次放行调用 {step, op, target?}
    lastCallAt: null,    // 最近一次调用（含被拒的）开始或结束时刻
    inflight: 0,
    holding: 0,          // 其中正在挂起等待（暂停中等用户点继续）的调用数
    pausedAt: null,
    stop: null,          // {at:{step,op}, turn, time, reason}
    resumed: false,      // running 但处于「已继续」提示态
    resumedAt: null,
    barRect: null,       // [x, y, w, h] 物理像素，由覆盖层回报
    session: null,       // {turn, enteredAt}：覆盖会话（进入后一直保持到退出）
    lastExit: null,      // 最近一次会话退出原因（SESSION_EXIT）
    thread: null,        // 最近一次调用的 thread_id（暂停令牌绑定它）
    pause: null,         // {token, thread, since}：只在内存里
    parked: false,       // 暂停中收到 turn_end：边框与光标跟随已收起，只留控制条
    resumedBy: null,     // RESUMED_BY：「已继续」提示文案按来源区分
  };

  function touch() { s.lastCallAt = now(); }

  /* 退出会话：running 回到 idle（暂停 / 中止状态不动，标志文件语义不变）。返回退出原因，没有会话时 null */
  function exitSession(reason) {
    if (s.status === STATUS.RUNNING) { s.status = STATUS.IDLE; s.resumed = false; }
    if (!s.session) return null;
    s.session = null; s.lastExit = reason;
    return reason;
  }

  /* 换轮判定：键不同即换轮；键为 null 时以长时间无调用近似换轮 */
  function isNewTurn(key) {
    if (!s.hasTurn) return true;
    if (key !== s.turn) return true;
    return key === null && s.lastCallAt !== null && now() - s.lastCallAt > NULL_TURN_GAP_MS;
  }

  /* 中止解除：轮次键可判断（中止时或当前任一非 null）时看键是否变化；都为 null 时看空闲超时 */
  function stopReleaseReason(key) {
    if (!s.stop) return null;
    if (s.stop.turn !== null || key !== null) return key !== s.stop.turn ? RELEASE.TURN : null;
    const since = Math.max(s.stop.time, s.lastCallAt ?? s.stop.time);
    return now() - since > STOP_IDLE_RELEASE_MS ? RELEASE.IDLE : null;
  }

  function release(reason) {
    if (!reason || s.status !== STATUS.STOPPED) return null;
    s.status = STATUS.IDLE; s.stop = null;
    return reason;
  }

  /* USER_PAUSED / USER_STOPPED 的 output：control 只放可控值（state / step / action=pc 方法名 / resume_token），
   * 从界面读来的控件名（target）只放顶层 */
  function haltResult() {
    if (s.status === STATUS.PAUSED) {
      const at = s.pausedAt ?? NO_STEP;
      const out = { ok: false, code: CODE_USER_PAUSED, message: MSG_USER_PAUSED,
                    control: { state: CONTROL_STATE.PAUSED, step: at.step ?? 0, action: at.method ?? null,
                               resume_token: s.pause?.token ?? null } };
      if (at.target) out.target = at.target;
      return out;
    }
    if (s.status === STATUS.STOPPED) {
      const out = { ok: false, code: CODE_USER_STOPPED, message: MSG_USER_STOPPED,
                    control: { state: CONTROL_STATE.STOPPED, step: s.stop.at.step, action: s.stop.at.method ?? null } };
      if (s.stop.reason === STOP_REASON.FAILSAFE) out.cause = s.stop.reason;
      return out;
    }
    return null;
  }

  function clearPause() { s.pausedAt = null; s.pause = null; s.parked = false; }

  const pauseDue = () => s.status === STATUS.PAUSED && s.pause !== null && now() - s.pause.since >= RESUME_TOKEN_TTL_MS;

  /* 暂停超过 RESUME_TOKEN_TTL_MS：令牌作废，回到空闲，控制条撤掉。返回是否发生了过期 */
  function expireIfDue() {
    if (!pauseDue()) return false;
    s.status = STATUS.IDLE; s.resumed = false; clearPause();
    s.session = null; s.lastExit = SESSION_EXIT.PAUSE_EXPIRED;
    return true;
  }

  /* 每次 pc.* 调用开始时调用。返回 {halt} 表示拒绝（不执行，会话不动），否则 {step, released?, exited?, entered}：
   * exited = 换轮时旧会话的退出原因，entered = 本次调用进入了新会话 */
  function beginCall(context, operation, target) {
    expireIfDue();
    const key = turnKey(context);
    s.thread = threadOf(context);
    const released = release(stopReleaseReason(key));
    if (isNewTurn(key)) { s.step = 0; }
    s.turn = key; s.hasTurn = true;
    const halt = haltResult();
    touch();
    if (halt) return { halt, released };
    const exited = s.session && s.session.turn !== key ? exitSession(SESSION_EXIT.NEW_TURN) : null;
    const entered = !s.session;
    if (entered) s.session = { turn: key, enteredAt: now() };
    s.step++;
    s.last = { step: s.step, op: shortOp(operation), method: operation, ...(target ? { target } : {}) };
    s.status = STATUS.RUNNING; s.resumed = false; s.inflight++;
    return { step: s.step, released, exited, entered };
  }

  /* pc.release：只结束本轮自己的会话；暂停态不收控制条；不清任何标志。返回 {ended, skipped?} */
  function endSession(context) {
    if (s.status === STATUS.PAUSED) return { ended: false, skipped: RELEASE_SKIP.PAUSED };
    if (!s.session) return { ended: false, skipped: RELEASE_SKIP.NO_SESSION };
    if (s.session.turn !== turnKey(context)) return { ended: false, skipped: RELEASE_SKIP.OTHER_TURN };
    exitSession(SESSION_EXIT.RELEASE);
    return { ended: true };
  }

  /* 宿主 control.turn_end：只结束 stream 一致的会话；暂停时只收边框与光标跟随（令牌、控制条保留）。
   * 晚到 / 重复 / 排在下一轮 pc.* 之后的通知都落到 skipped。纯内存操作 */
  function turnEnd(context) {
    const key = turnKey(context);
    if (!s.session) return { ended: false, skipped: TURN_END_SKIP.NO_SESSION };
    if (key === null || s.session.turn !== key) return { ended: false, skipped: TURN_END_SKIP.OTHER_STREAM };
    if (s.status === STATUS.PAUSED) {
      s.session = null; s.lastExit = SESSION_EXIT.TURN_END; s.parked = true;
      return { ended: true, parked: true };
    }
    exitSession(SESSION_EXIT.TURN_END);
    return { ended: true };
  }

  /* 宿主 control.resume：令牌与 thread 都匹配、仍在暂停、未过期才继续。成功返回 {step, action}，否则 null */
  function hostResume(token, context) {
    expireIfDue();
    if (s.status !== STATUS.PAUSED || !s.pause) return null;
    const tokenOk = tokenEquals(token, s.pause.token);
    const thread = threadOf(context);
    if (!tokenOk || thread === null || thread !== s.pause.thread) return null;
    const at = { step: s.pausedAt?.step ?? 0, action: s.pausedAt?.method ?? null };
    resume(RESUMED_BY.HOST);
    return at;
  }

  /* 宿主 control.status：只读，不改任何状态 */
  function pauseState(token) {
    const live = s.status === STATUS.PAUSED && s.pause !== null && !pauseDue() && tokenEquals(token, s.pause.token);
    return live ? CONTROL_STATE.PAUSED : CONTROL_STATE.EXPIRED;
  }

  /* Worker dispose 时一并收掉；覆盖层进程退出时也收，但暂停态保留（下次重画会把控制条画回来） */
  function dropSession(reason) {
    if (reason !== SESSION_EXIT.DISPOSE && s.status === STATUS.PAUSED) return null;
    return exitSession(reason);
  }

  function endCall() {
    if (s.inflight > 0) s.inflight--;
    touch();
  }

  /* 挂起等待的调用计入在途（delta = +1 进入挂起 / -1 结束挂起），不触发空闲退出 */
  function holdCall(delta) { s.inflight = Math.max(0, s.inflight + delta); s.holding = Math.max(0, s.holding + delta); }

  /* 调用途中（batch / scroll_until 每一步之前、宿主事件间隙）检查：暂停或中止就给出拒绝结果 */
  function checkHalt() { return haltResult(); }

  function pause() {
    if (s.status !== STATUS.RUNNING && s.status !== STATUS.IDLE) return false;
    s.status = STATUS.PAUSED; s.resumed = false; s.pausedAt = { ...s.last };
    s.pause = { token: newToken(), thread: s.thread, since: now(), issued: false }; s.parked = false;
    return true;
  }

  /* 控制条 / 快捷键（by=BAR，退化方案：提示用户去对话里发消息）或宿主卡片（by=HOST）结束暂停；令牌随之作废 */
  function resume(by = RESUMED_BY.BAR) {
    if (s.status !== STATUS.PAUSED) return false;
    s.status = STATUS.RUNNING; s.resumed = true; s.resumedAt = now(); s.resumedBy = by;
    const at = { step: s.pausedAt?.step ?? 0, op: s.pausedAt?.op ?? null };
    clearPause();
    onResume(at);
    return true;
  }

  function stop(reason = STOP_REASON.USER) {
    if (s.status === STATUS.STOPPED) return false;
    const at = s.status === STATUS.PAUSED && s.pausedAt ? s.pausedAt : s.last;
    s.stop = { at: { step: at.step, op: at.op, method: at.method ?? null }, turn: s.turn, time: now(), reason };
    s.status = STATUS.STOPPED; s.resumed = false; clearPause();
    // 中止 / 结束 / FAILSAFE 立即退出会话（覆盖层仍按 STOPPED 视图红闪、显示中止文案后淡出）
    if (s.session) { s.session = null; s.lastExit = reason === STOP_REASON.FAILSAFE ? SESSION_EXIT.FAILSAFE : SESSION_EXIT.STOP; }
    return true;
  }

  /* 带本次令牌的 USER_PAUSED 已交回 Agent（宿主据此显示卡片）：之后卡片开关才生效。返回是否新标记 */
  function markIssued(token) {
    if (s.status !== STATUS.PAUSED || !s.pause || s.pause.issued || !tokenEquals(token, s.pause.token)) return false;
    s.pause.issued = true;
    return true;
  }

  function toggle() { return s.status === STATUS.PAUSED ? resume(RESUMED_BY.BAR) : pause(); }

  /* 定时器驱动：running 且无在途调用超过 SESSION_IDLE_EXIT_MS → 退出会话回到 idle；
   * 「已继续」提示先停留 RESUME_NOTICE_MS（控制条由覆盖层自己淡出），再按兜底计时；无轮次键的中止超时 → 解除。暂停态不计时 */
  function tick() {
    if (expireIfDue()) return VIEW.IDLE;
    if (s.status === STATUS.STOPPED) return release(stopReleaseReason(s.stop.turn)) ? VIEW.IDLE : null;
    const since = s.resumed ? s.resumedAt + RESUME_NOTICE_MS : s.lastCallAt;
    if (s.status === STATUS.RUNNING && s.inflight === 0 && since !== null && now() - since >= SESSION_IDLE_EXIT_MS) {
      exitSession(s.resumed ? SESSION_EXIT.RESUMED : SESSION_EXIT.IDLE);
      return VIEW.IDLE;
    }
    return null;
  }

  /* 中止后能否靠换轮自动解除；不能时控制条显示「解除」按钮 */
  function manualRelease() { return s.status === STATUS.STOPPED && s.stop.turn === null; }

  /* running 且没有在途调用 = 两次调用之间的等待态（会话保持，控制条显示「思考下一步…」） */
  function view() {
    if (s.status === STATUS.PAUSED && s.parked) return VIEW.PARKED;
    if (s.status === STATUS.RUNNING && s.resumed) return VIEW.RESUMED;
    if (s.status === STATUS.RUNNING && s.inflight === 0) return VIEW.WAITING;
    return s.status;
  }

  function setBarRect(rect) {
    s.barRect = Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite) ? rect.slice() : null;
  }

  function isProtected(x, y) {
    const r = s.barRect;
    if (!r || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    const m = BAR_PROTECT_MARGIN_PX;
    return x >= r[0] - m && x < r[0] + r[2] + m && y >= r[1] - m && y < r[1] + r[3] + m;
  }

  return {
    beginCall, endCall, checkHalt, haltResult, pause, resume: (by = RESUMED_BY.BAR) => resume(by), stop, toggle, tick,
    endSession, dropSession, turnEnd, hostResume, pauseState, markIssued, holdCall,
    release: () => release(RELEASE.MANUAL), manualRelease, view, setBarRect, isProtected,
    get status() { return s.status; },
    get session() { return s.session ? { ...s.session } : null; },
    get lastExit() { return s.lastExit; },
    get step() { return s.step; },
    get last() { return s.last; },
    get inflight() { return s.inflight; },
    get holding() { return s.holding; },
    get resumedBy() { return s.resumedBy; },
    get parked() { return s.parked; },
    get tokenIssued() { return Boolean(s.pause?.issued); },
  };
}
