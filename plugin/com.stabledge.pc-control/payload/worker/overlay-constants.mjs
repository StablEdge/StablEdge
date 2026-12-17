/* 操控覆盖层 / 暂停中止的常量单一来源：错误码、文案、时长、快捷键。
 * 覆盖层进程（overlay.ps1 + overlay-*.cs）不内置任何文案和时长，全部由 Worker 下发。 */

export const STATUS = Object.freeze({ IDLE: "idle", RUNNING: "running", PAUSED: "paused", STOPPED: "stopped" });

/* 覆盖层显示模式：比 STATUS 多两个：「已继续」提示态（状态是 running，但只显示提示后淡出）；
 * 「等待」态（running 且没有在途调用：两次 pc.* 之间 Agent 在想下一步，会话保持） */
export const VIEW = Object.freeze({ ...STATUS, RESUMED: "resumed", WAITING: "waiting", PARKED: "parked" });
/* PARKED：暂停中宿主通知本轮结束（control.turn_end）——边框和光标跟随收掉，只留控制条 */

export const CODE_USER_PAUSED = "USER_PAUSED";
export const CODE_USER_STOPPED = "USER_STOPPED";
export const CODE_CONTROL_BAR_PROTECTED = "CONTROL_BAR_PROTECTED";
export const CODE_FAILSAFE = "FAILSAFE";
export const HALT_CODES = Object.freeze([CODE_USER_PAUSED, CODE_USER_STOPPED]);

export const MSG_USER_PAUSED = "用户暂停了电脑控制。先别再调用 pc.*，告诉用户当前进度；用户回来后先截图确认再继续。";
export const MSG_USER_STOPPED = "用户点击了中止。本轮不要再调用任何 pc.* 工具，简要说明停在哪一步即可。";
export const MSG_BAR_PROTECTED = "目标坐标落在 StablEdge 控制条上，控制条区域禁止 Agent 点击。换一个坐标，或请用户把控制条拖开";
export const MSG_HOTKEY_PROTECTED = "这是电脑控制的暂停/中止快捷键，Agent 不能发送";

/* 中止解除原因 */
export const RELEASE = Object.freeze({ TURN: "new_turn", IDLE: "idle_timeout", MANUAL: "manual" });
/* 中止来源 */
export const STOP_REASON = Object.freeze({ USER: "user", HOTKEY: "hotkey", FAILSAFE: "failsafe" });

/* ---- 时长（毫秒） ---- */
/* 会话进入 / 退出 / 兜底超时的时长见 overlay-session-constants.mjs（原 3 秒空闲淡出已由会话兜底退出取代） */
export const STOP_FLASH_MS = 1200;           // 中止时边框红闪
export const STOP_FADE_DELAY_MS = 600;       // 中止后控制条多久开始淡出
export const STOP_FADE_MS = 1600;            // 中止后控制条淡出时长
export const RESUME_NOTICE_MS = 4000;        // 「已继续」提示停留时长，之后淡出
export const STOP_IDLE_RELEASE_MS = 60000;   // 无法判断换轮（thread_id/stream_id 为 null）时，中止多久无调用后自动解除
export const NULL_TURN_GAP_MS = 60000;       // 无轮次键时，两次调用间隔超过它就把步数归零
export const OVERLAY_ACK_TIMEOUT_MS = 300;   // 等覆盖层回报控制条位置 / 截图前隐藏完成的上限
export const OVERLAY_READY_TIMEOUT_MS = 20000;
export const OVERLAY_MAX_STARTS = 3;         // 覆盖层进程最多启动次数，超过就放弃（不影响输入功能）
export const UIA_PROBE_TIMEOUT_MS = 400;     // 覆盖层在坐标处探测控件的上限，超时画准星圈
export const TICK_MS = 250;                  // 状态机定时检查（会话兜底退出、中止超时解除）的间隔

/* Worker 与 host.ps1 之间的暂停/中止标志文件：内容是状态名，宿主在每个输入事件间隙检查。
 * 环境变量名、文件内容必须与 host-scroll.ps1 的 HALT_ENV / halt-native.cs 的 PcHalt.CheckHalt 一致 */
export const HALT_ENV = "PC_CONTROL_HALT_FILE";
export const HALT_FILE_PREFIX = "halt-";
export const HALT_FILE_EXT = ".flag";

/* 控制条禁点区外扩（物理像素） */
export const BAR_PROTECT_MARGIN_PX = 4;

/* ---- 全局快捷键（RegisterHotKey） ---- */
const MOD_ALT = 0x0001;
const MOD_CONTROL = 0x0002;
const MOD_SHIFT = 0x0004;
const VK_ESCAPE = 0x1b;
const VK_P = 0x50;
export const HOTKEY_ACTION = Object.freeze({ STOP: "stop", TOGGLE: "toggle" });
export const HOTKEYS = Object.freeze([
  Object.freeze({ action: HOTKEY_ACTION.STOP, label: "Ctrl+Alt+Esc", mods: MOD_CONTROL | MOD_ALT, vk: VK_ESCAPE, keys: ["ctrl", "alt", "esc"] }),
  Object.freeze({ action: HOTKEY_ACTION.TOGGLE, label: "Ctrl+Alt+Shift+P", mods: MOD_CONTROL | MOD_ALT | MOD_SHIFT, vk: VK_P, keys: ["ctrl", "alt", "shift", "p"] }),
]);
export const HOTKEY_STOP_LABEL = HOTKEYS[0].label;
export const HOTKEY_PAUSE_LABEL = HOTKEYS[1].label;
/* pc.hotkey 里按键名的同义词归一（与 host.ps1 Resolve-Vk 的名字一致） */
export const KEY_ALIASES = Object.freeze({ control: "ctrl", escape: "esc", menu: "alt" });
/* 热键注册失败（被其它程序占用）时：控制条按钮不再显示 kbd 提示，tooltip 改成这句 */
export const MSG_HOTKEY_UNAVAILABLE = "快捷键被其他程序占用，请直接点按钮";

/* 控制条按钮动作（覆盖层 click 事件里的 action） */
export const BAR_ACTION = Object.freeze({ PAUSE: "pause", RESUME: "resume", STOP: "stop", END: "end", RELEASE: "release" });
export const BUTTON_STYLE = Object.freeze({ PLAIN: "plain", STOP: "stop", GO: "go" });
export const BUTTON_ICON = Object.freeze({ PAUSE: "pause", PLAY: "play", STOP: "stop", NONE: "none" });

/* ---- 控制条 / 光标文案 ---- */
export const TEXT = Object.freeze({
  RUNNING_TITLE: "StablEdge 正在操作电脑",
  WAITING_SUB: "思考下一步…",
  STEP_PREFIX: "第 ",
  STEP_SUFFIX: " 步",
  SEP: " · ",
  PAUSE: "暂停",
  STOP: "中止",
  PAUSED_TITLE: "已暂停",
  PAUSED_SUB: "Agent 已收到，等你点继续",
  HOLD_SUB: "Agent 在等你，点继续后它会重新做这一步",   // 有调用正在挂起等待（Agent 还没收到暂停结果）
  PAUSED_LIVE_SUB: "点继续，Agent 会接着做",  // 卡片已上线、Agent 还没收到暂停结果、此刻没有调用在挂起
  RESUME: "继续",
  END: "结束",
  STOPPED_TITLE: "已中止",
  STOPPED_SUB: "本轮不会再操作电脑",
  STOPPED_MANUAL_SUB: "需要时点「解除」恢复电脑控制",
  RELEASE: "解除",
  RESUMED_TITLE: "已继续",
  RESUMED_SUB: "请在对话里发条消息让 Agent 接着做",
  PARKED_SUB: "本轮已结束，点继续后在对话里发条消息",   // 暂停中本轮结束、Agent 没收到过暂停结果（没有卡片）
  CURSOR_RUNNING: "StablEdge",
  CURSOR_PAUSED: "已暂停",
  CURSOR_STOPPED: "已中止",
});

/* 半角圆括号坐标：「点击 · (x, y)」 */
export function pointText(x, y) { return `(${Math.round(x)}, ${Math.round(y)})`; }
export function stepText(step, what) { return `${TEXT.STEP_PREFIX}${step}${TEXT.STEP_SUFFIX}${what ? TEXT.SEP + what : ""}`; }
