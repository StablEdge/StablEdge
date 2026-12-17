/* 覆盖层「会话」常量：Agent 控制电脑的进入 / 保持 / 退出，以及光标跟随层。
 * 会话 = 某个 (thread_id, stream_id) 第一次调用 pc.* 起，到 pc.release / 中止 / 换轮 / 兜底超时 / Worker 退出为止。
 * 会话期间覆盖层一直保留：两次调用之间控制条显示等待态（TEXT.WAITING_SUB），边框照常呼吸。 */

/* ---- 时长（毫秒） ---- */
export const SESSION_IDLE_EXIT_MS = 20000;   // 兜底：连续这么久没有任何 pc.* 调用就退出会话（Agent 忘了调 pc.release）
export const ENTER_FADE_MS = 300;            // 进入会话：边框与控制条淡入
export const EDGE_SWEEP_MS = 300;            // 进入会话：边框从四角向每条边中间扫开
export const EXIT_FADE_MS = 400;             // 退出会话：边框、控制条、光标跟随层一起淡出

/* ---- 光标跟随层（overlay-follow.cs） ---- */
export const FOLLOW_INTERVAL_MS = 16;        // 读真实光标位置（GetCursorPos）的间隔
export const CURSOR_SCALE = 2;               // 跟随箭头相对系统光标的放大倍数
export const FOLLOW_USER_CURSOR = true;      // true：用户自己动鼠标时也跟；false：只在 Agent 移动鼠标后的 LINGER 内显示
export const FOLLOW_AGENT_LINGER_MS = 1500;  // FOLLOW_USER_CURSOR=false 时，Agent 移动鼠标后跟随层停留多久

/* 启动时随 init 下发给覆盖层进程（覆盖层不内置任何时长） */
export const FOLLOW_CONFIG = Object.freeze({
  interval_ms: FOLLOW_INTERVAL_MS,
  scale: CURSOR_SCALE,
  user: FOLLOW_USER_CURSOR,
  linger_ms: FOLLOW_AGENT_LINGER_MS,
});

/* 会话退出原因（pc.probe 的 control.last_exit，便于排查） */
export const SESSION_EXIT = Object.freeze({
  RELEASE: "release",          // Agent 调了 pc.release
  IDLE: "idle_timeout",        // SESSION_IDLE_EXIT_MS 兜底
  STOP: "stop",                // 用户点中止 / 结束 / 按快捷键
  FAILSAFE: "failsafe",        // 鼠标停在左上角
  NEW_TURN: "new_turn",        // 来了不同的 stream_id
  RESUMED: "resumed",          // 暂停后点「继续」：提示停留 RESUME_NOTICE_MS 后退出
  DISPOSE: "dispose",          // Worker 退出
  OVERLAY_GONE: "overlay_gone", // 覆盖层进程退出
  TURN_END: "turn_end",        // 宿主通知本轮结束（control.turn_end，stream_id 与会话一致）
  PAUSE_EXPIRED: "pause_expired", // 暂停超过 RESUME_TOKEN_TTL_MS 无人处理，自动回到空闲
});

/* pc.release 没有结束会话时的原因 */
export const RELEASE_SKIP = Object.freeze({
  NO_SESSION: "no_session",    // 当前没有会话（已退出，或从未进入）
  PAUSED: "paused",            // 暂停态：控制条保留到用户点「继续」或「结束」
  OTHER_TURN: "other_turn",    // 会话属于别的轮次，只结束本轮自己的
});
