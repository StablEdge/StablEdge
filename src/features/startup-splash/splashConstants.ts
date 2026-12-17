/**
 * 启动加载动画（第七版）的尺寸、时间表和节奏。规格见
 * `logo-design/loading/接入说明.md`（第七版）；原型是同目录的 `loading-prototype.html`。
 * 时间表单位是秒，0 秒是视频出第一帧的时刻；其余带 `_MS` 后缀的是毫秒。
 */

/** 标志的一格 = 一个字符 = 16 个 CSS 像素（100% ～ 200% 缩放下都是整数个设备像素）。 */
export const SPLASH_CELL_CSS_PX = 16;
/** 新标志 8×8 格。 */
export const SPLASH_MARK_CELLS = 8;
/** 线条画布四周各多留的格数：格线两头最多伸出 2.5 格，老燕子按宽度放进 8 格。 */
export const SPLASH_MARGIN_CELLS = 3;
/** 老燕子的嘴尖对准新标志第 4 行格子的中线。 */
export const SPLASH_BEAK_ROW = 3.5;
/** 标志中心在窗口里的高度比例；视频里燕子中心固定在（宽的一半，高的 44% 取整）。 */
export const SPLASH_MARK_TOP_RATIO = 0.44;
/** 找整数设备像素对齐的 CSS 坐标时，左右各试几个像素。 */
export const SPLASH_SNAP_SEARCH_PX = 12;
export const SPLASH_SNAP_EPSILON = 1e-4;

/** 老标志线条的粗细（CSS 像素）；描边减去填充后只剩外沿那一半。 */
export const SPLASH_HAIR_CSS_PX = 1.5;
/** 格线整体透明度。 */
export const SPLASH_GRID_ALPHA = 0.24;
/** 格线两端渐隐各占这条线当前长度的比例。 */
export const SPLASH_GRID_FADE = 0.28;
/** 格线贴图（横 N×1、竖 1×N）的长度。不用 canvas 渐变填充：WebView2 冷启动会卡 83ms（说明第六节）。 */
export const SPLASH_GRID_STRIP_PX = 256;
/** 格线比这短（设备像素）就不画。 */
export const SPLASH_GRID_MIN_DEV_PX = 2;
/** 各条格线开始长的时刻错开：错开量占整段的比例、每条线自己用整段的比例。 */
export const SPLASH_GRID_STAGGER = 0.4;
export const SPLASH_GRID_GROW_SHARE = 0.6;
/** 错开顺序用的取模步长（竖线 ×3、横线 ×5+2，对 7 取模），每次播放长得一样。 */
export const SPLASH_GRID_ORDER = { vMul: 3, hMul: 5, hAdd: 2, mod: 7, span: 6 } as const;
/** 里面 7 条竖线 [上, 下]、7 条横线 [左, 右] 两头各伸出 8 格范围多少格（负数是缩进来）。 */
export const SPLASH_GRID_V: readonly (readonly [number, number])[] = [
  [1.6, 0.4],
  [0.2, 2.2],
  [2.4, 1.0],
  [0.8, -0.4],
  [1.9, 1.7],
  [-0.3, 2.5],
  [1.2, 0.6],
];
export const SPLASH_GRID_H: readonly (readonly [number, number])[] = [
  [0.5, 1.8],
  [2.3, 0.1],
  [-0.4, 1.1],
  [1.4, 2.4],
  [0.3, 0.7],
  [2.0, -0.2],
  [0.9, 1.5],
];

/** 时间表（秒）。每一项「从几秒到几秒」，缓入缓出。 */
export const SPLASH_TIMELINE = {
  fieldIn: [0.0, 0.6],
  fieldOut: [2.85, 3.55],
  lineDraw: [2.3, 3.25],
  lineOut: [3.85, 4.55],
  gridIn: [3.05, 3.9],
  gridOut: [4.1, 4.8],
  fillStart: 3.6,
  fillSpread: 0.5,
  fillEach: 0.5,
  end: 4.8,
} as const;

/** 填格时每格的透明度分几档跳（与流光同为有级）。 */
export const SPLASH_FILL_LEVELS = 5;
/** 透明度低于这个就当作看不见（视频层隐藏、线条不画）。 */
export const SPLASH_VISIBLE_EPSILON = 0.002;
/** 填格分档时防浮点误差的余量。 */
export const SPLASH_LEVEL_EPSILON = 1e-6;
/** 填格扫过去的方向：u = (列 + 0.5 × 行) / (7 + 0.5 × 7)。 */
export const SPLASH_FILL_ROW_WEIGHT = 0.5;

/** 流光：每格延迟 (列 + 0.35 × 行) × 75ms，1.6s 一遍；先 settle 320ms，再隔 900ms 进 wave。 */
export const SPLASH_WAVE_ROW_WEIGHT = 0.35;
export const SPLASH_WAVE_STEP_MS = 75;
export const SPLASH_WAVE_PERIOD_MS = 1600;
export const SPLASH_SETTLE_MS = 320;
export const SPLASH_WAVE_OFFSET_MS = 900;

/** 第一幕视频：2.8 秒、60 帧每秒。 */
export const SPLASH_VIDEO_DURATION_S = 2.8;
export const SPLASH_VIDEO_FPS = 60;
/** 视频播到最后这么多秒内不判卡住。 */
export const SPLASH_VIDEO_TAIL_S = 0.1;
/** 等视频出第一帧最多等这么久，等不到就从画线开始。 */
export const SPLASH_FIRST_FRAME_TIMEOUT_MS = 500;
/** 播到一半视频卡住超过这么久（秒），视频淡掉，从线条接着走。 */
export const SPLASH_STALL_S = 0.25;
/** 退路里视频层淡掉的时长，以及淡完后再隐藏的余量。 */
export const SPLASH_FIELD_DROP_FADE_MS = 200;
export const SPLASH_FIELD_DROP_SETTLE_MS = 20;

/** 加载完成时整页淡出。 */
export const SPLASH_LEAVE_MS = 320;
/** 标志落版（流光开始 / 减少动态效果时标志淡入完）后至少停这么久才淡出（用户 11-22 要求）。 */
export const SPLASH_MIN_HOLD_MS = 2000;
/**
 * 落版信号的兜底：窗口藏在托盘时 requestAnimationFrame 不跑，落版可能迟迟不来。最长的正常路径
 * 约 6 秒（等第一帧 0.5 + 视频临尾卡住 2.95 + 从画线重走 2.5），留余量取 8 秒。
 */
export const SPLASH_SETTLE_FALLBACK_MS = 8000;
/** 登录后的等待：标志整体淡入，淡完再进流光。 */
export const SPLASH_STATIC_FADE_MS = 250;
/** 减少动态效果：标志淡入后停住，不流光。 */
export const SPLASH_REDUCED_FADE_MS = 420;

/** 三种形态。 */
export const SPLASH_MODE = {
  /** 首次启动：视频 → 画线 → 格线 → 填格 → 流光。 */
  FULL: "full",
  /** 登录后的等待：标志淡入，然后流光，不加载视频。 */
  STATIC: "static",
  /** 减少动态效果：标志淡入后停住，不加载视频。 */
  REDUCED: "reduced",
} as const;
export type SplashMode = (typeof SPLASH_MODE)[keyof typeof SPLASH_MODE];

/** 根节点上的 data-splash-phase：播放中 / 流光等待 / 静止。测试与截图用它判形态。 */
export const SPLASH_PHASE = {
  PLAYING: "playing",
  WAITING: "waiting",
  STILL: "still",
} as const;
export type SplashPhase = (typeof SPLASH_PHASE)[keyof typeof SPLASH_PHASE];

/** 根节点上的 data-splash-field：第一幕视频的状态。 */
export const SPLASH_FIELD_STATE = {
  NONE: "none",
  PLAYING: "playing",
  DROPPED: "dropped",
} as const;
export type SplashFieldState = (typeof SPLASH_FIELD_STATE)[keyof typeof SPLASH_FIELD_STATE];
