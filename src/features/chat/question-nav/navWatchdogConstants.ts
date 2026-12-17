/**
 * 问题导航卡死自检（navWatchdog）的阈值与日志参数。只写前端日志通道（logger → host.log），
 * 不新增宿主命令。
 */

/** host.log 里的行首标记。 */
export const NAV_WATCHDOG_LOG_PREFIX = "[qnav-watchdog]";

/** 超过这个时长（ms）的长任务才记一条 longtask。 */
export const NAV_WATCHDOG_LONG_TASK_MS = 1_000;

/** 限流窗口（ms）：longtask 与熔断日志都按这个窗口计条数。 */
export const NAV_WATCHDOG_LOG_WINDOW_MS = 60_000;

/** 每个限流窗口最多写几条 longtask。 */
export const NAV_WATCHDOG_LONG_TASK_LOGS_PER_WINDOW = 5;

/** 同一个熔断触发点每个限流窗口最多写几条 warn。 */
export const NAV_WATCHDOG_FUSE_LOGS_PER_WINDOW = 3;

/**
 * 熔断上限：同一个宏任务里循环入口（换窗口 / 程序化滚动 / reveal）累计超过这么多次就停住，
 * 下一个宏任务清零。正常一次用户操作只有个位数：
 * 3000 条用户序列的压力测试（ChatQuestionNav.bounded.test）整个用例不到 10 次。
 */
export const NAV_WATCHDOG_BURST_LIMIT = 100;

/**
 * 熔断计数的兜底过期（ms）：清零用的 setTimeout 丢了（测试里切回真实计时器会丢弃挂起的
 * 假计时器）时，距这一轮第一次计数超过这么久也清零，免得把导航永久锁死。
 */
export const NAV_WATCHDOG_BURST_STALE_MS = 2_000;

/** 心跳间隔（ms）：只在有导航挂载时运行。 */
export const NAV_WATCHDOG_HEARTBEAT_MS = 60_000;

/**
 * 每次心跳前用 rAF 数帧的采样时长（ms）。不常驻 rAF 循环：常驻会让页面每帧都跑主线程任务。
 * 采样期内帧数为 0 而计时器照常触发，即 JS 活着、渲染被节流 / 挂起。
 */
export const NAV_WATCHDOG_FRAME_PROBE_MS = 1_000;

/** 快照里最多带几个导航实例（保活的多个 tab 各有一个）。 */
export const NAV_WATCHDOG_MAX_SNAPSHOTS = 4;

/** 熔断日志里调用栈截取的帧数。 */
export const NAV_WATCHDOG_STACK_FRAMES = 8;

/** 熔断的触发点：换窗口（setStored）、程序化滚动（scrollTo）、reveal。 */
export const NAV_WATCHDOG_POINT = {
  SET_STORED: "setStored",
  SCROLL_TO: "scrollTo",
  REVEAL: "reveal",
} as const;

export type NavWatchdogPoint = (typeof NAV_WATCHDOG_POINT)[keyof typeof NAV_WATCHDOG_POINT];

/** 只计数、不熔断的事件（进快照）。 */
export const NAV_WATCHDOG_COUNTER = {
  RENDER: "render",
  SYNC: "syncScrollTop",
} as const;

export type NavWatchdogCounter =
  | NavWatchdogPoint
  | (typeof NAV_WATCHDOG_COUNTER)[keyof typeof NAV_WATCHDOG_COUNTER];
