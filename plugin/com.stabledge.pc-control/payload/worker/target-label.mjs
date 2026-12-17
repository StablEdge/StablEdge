/* 覆盖层上的动作文案与目标描述（纯逻辑）。
 * - 控制条显示「第 N 步 · <动作>」；动作 = 动词 + 目标（控件名优先，其次坐标）。
 * - 坐标类操作把点下发给覆盖层，由覆盖层探测该点控件画高亮框；探测不到控件树时降级画准星圈，
 *   标签用 fallback（「点击 · (x, y)」）。
 * - 禁点区：列出本次调用会落下鼠标的所有坐标，供 CONTROL_BAR_PROTECTED 检查。 */
import { pointText, TEXT } from "./overlay-constants.mjs";
import { keyName } from "./key-args.mjs";

export const VERB = Object.freeze({
  click: "点击", move: "移动鼠标", mouse_button: "按下鼠标", drag: "拖动", scroll: "滚动",
  type: "输入文字", key: "按键", hotkey: "快捷键", screenshot: "截图", pixel: "取色",
  info: "读取屏幕信息", windows: "列出窗口", focus: "切换窗口", window_state: "调整窗口",
  clipboard_get: "读取剪贴板", clipboard_set: "写入剪贴板", wait: "等待", batch: "批量操作",
  ui_tree: "读取控件树", ui_find: "查找控件", ui_at: "识别控件", ui_focused: "读取焦点控件",
  ui_action: "操作控件", ui_scroll: "滚动控件", scroll_until: "滚动查找", ui_text: "查找文字", probe: "自检",
});

/* ui_action 的 action → 动词 */
const UI_ACTION_VERB = Object.freeze({
  invoke: "点击", click: "点击", set_value: "填写", toggle: "切换", select: "选择", expand: "展开",
  collapse: "收起", focus: "聚焦", scroll_into_view: "滚动到", get_value: "读取", read_text: "读取",
});
const UI_ACTION_DEFAULT = "invoke";
const TYPE_PREVIEW_CHARS = 12;
const ELLIPSIS = "…";
const KEY_JOIN = "+";

function isNum(v) { return typeof v === "number" && Number.isFinite(v); }
function clip(s, n) { const t = String(s); return t.length > n ? t.slice(0, n) + ELLIPSIS : t; }

function selectorName(input) {
  return input?.name || input?.name_contains || input?.automation_id || input?.title || null;
}

/* 返回 {what, verb, target?, point?, fallback?}：target 是写进 paused_at.target 的简短描述 */
export function describe(op, input = {}) {
  const verb = VERB[op] || op;
  const point = isNum(input?.x) && isNum(input?.y) ? [input.x, input.y] : null;
  if (op === "drag" && isNum(input?.x1) && isNum(input?.y1)) {
    const target = `${pointText(input.x1, input.y1)} → ${pointText(input.x2, input.y2)}`;
    return { verb, what: verb + TEXT.SEP + target, target, point: [input.x1, input.y1], fallback: verb + TEXT.SEP + pointText(input.x1, input.y1) };
  }
  if (op === "ui_action" || op === "ui_scroll" || op === "scroll_until") {
    const v = op === "ui_action" ? (UI_ACTION_VERB[input?.action || UI_ACTION_DEFAULT] || verb) : verb;
    const name = selectorName(op === "scroll_until" ? input?.target : input) || input?.ref || null;
    return name ? { verb: v, what: v + TEXT.SEP + clip(name, TYPE_PREVIEW_CHARS * 2), target: String(name) } : { verb: v, what: v };
  }
  if (op === "type" && typeof input?.text === "string") {
    return { verb, what: `${verb}${TEXT.SEP}“${clip(input.text, TYPE_PREVIEW_CHARS)}”` };
  }
  if (op === "key" && keyName(input)) { const k = keyName(input); return { verb, what: verb + TEXT.SEP + k, target: String(k) }; }
  if (op === "hotkey" && Array.isArray(input?.keys)) {
    const k = input.keys.join(KEY_JOIN); return { verb, what: verb + TEXT.SEP + k, target: k };
  }
  if (op === "focus" || op === "window_state") {
    const name = selectorName(input);
    return name ? { verb, what: verb + TEXT.SEP + clip(name, TYPE_PREVIEW_CHARS * 2), target: String(name) } : { verb, what: verb };
  }
  if (point) {
    const fallback = verb + TEXT.SEP + pointText(point[0], point[1]);
    return { verb, what: fallback, target: pointText(point[0], point[1]), point, fallback };
  }
  return { verb, what: verb };
}

/* 本次调用会把鼠标落下或移到的坐标（含 batch 里的每一步），用于禁点区检查 */
export function pointsOf(op, input = {}) {
  const pts = [];
  const add = (x, y) => { if (isNum(x) && isNum(y)) pts.push([x, y]); };
  switch (op) {
    case "click": case "move": case "scroll": add(input?.x, input?.y); break;
    case "drag": add(input?.x1, input?.y1); add(input?.x2, input?.y2); break;
    default: break;
  }
  return pts;
}

/* 宿主返回里的控件框（ui_action 选择器模式回带 element.box） */
export function resultBox(result) {
  const box = result?.element?.box ?? result?.box;
  return Array.isArray(box) && box.length === 4 && box.every(isNum) ? box : null;
}
