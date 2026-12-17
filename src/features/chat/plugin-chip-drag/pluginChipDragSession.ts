/**
 * 宿主拖拽会话（契约第 4 节）：主窗口内拖拽（`chat.chip_drag`）与独立窗口拖拽共用。
 *
 * 同一时刻只有一个会话；新开会话会先取消旧的（同一界面开了新的 drag_id 也走这里）。
 * 会话负责高亮（按指针重算，落在指针所在的那一栏）、跟随指针的预览、松手投递，以及宿主自己的
 * 取消：Esc、窗口失焦或隐藏、来源界面卸载、超过 {@link PLUGIN_CHIP_DRAG_MAX_MS}。
 *
 * 主窗口内拖拽（source = "surface"）还会自己监听主窗口的指针：原型实测（报告见
 * `.scratch-review/chip-drag-proto/`）跨站 iframe 里的 setPointerCapture 管不到 iframe 外面，
 * 指针一出 iframe，move / up 就直接送到主窗口。这段由宿主读到的坐标是可信的；
 * 指针在 iframe 里时坐标是插件报的，宿主无法独立核实（风险说明见 bridge 处理器）。
 */
import {
  clearChatDropHover,
  deliverPluginChipToChatAt,
  hoverPluginChipTargetAt,
  resetChatDropCancel,
  type PluginChipDropRequest,
  type ViewportPoint,
} from "../../../platform/chatDropTargets";
import { logger } from "../../../platform/log";
import {
  PLUGIN_CHIP_DRAG_CANCEL_KEY,
  PLUGIN_CHIP_DRAG_CANCEL_REASON,
  PLUGIN_CHIP_DRAG_LIVENESS_POLL_MS,
  PLUGIN_CHIP_DRAG_LOG_TAG,
  PLUGIN_CHIP_DRAG_MAX_MS,
} from "./constants";
import { createPluginChipDragPreview, type PluginChipDragPreview } from "./pluginChipDragPreview";
import { findPluginChipDecl, type PluginChatChipDecl } from "./pluginChipPort";

export type PluginChipDragSource = "surface" | "window";

/** 会话怎么结束的：`inserted` = 松手命中了接包裹的输入框；没放入时带原因。 */
export interface PluginChipDragOutcome {
  inserted: boolean;
  reason?: string;
}

export interface BeginPluginChipDragInput {
  dragId: string;
  draft: PluginChipDropRequest;
  source: PluginChipDragSource;
  /** 已查到的声明（画预览用）；缺省时会话自己查一次，查不到就只不画预览。 */
  decl?: PluginChatChipDecl | null;
  /** 来源界面是否还在；返回 false 即按「卸载」取消。 */
  isSourceAlive?: () => boolean;
  /** 会话结束（放入、没命中、取消、超时）时回调一次。 */
  onSettled?: (outcome: PluginChipDragOutcome) => void;
}

interface ActiveDrag {
  dragId: string;
  draft: PluginChipDropRequest;
  source: PluginChipDragSource;
  preview: PluginChipDragPreview;
  onSettled?: (outcome: PluginChipDragOutcome) => void;
  dispose: () => void;
}

let active: ActiveDrag | null = null;

function matches(dragId: string): ActiveDrag | null {
  return active && active.dragId === dragId ? active : null;
}

function settle(drag: ActiveDrag, outcome: PluginChipDragOutcome): void {
  if (active !== drag) return;
  active = null;
  drag.dispose();
  drag.preview.remove();
  clearChatDropHover();
  resetChatDropCancel();
  if (outcome.reason) {
    logger.info(`${PLUGIN_CHIP_DRAG_LOG_TAG} drag ended without insert`, {
      source: drag.source,
      reason: outcome.reason,
    });
  }
  drag.onSettled?.(outcome);
}

function pointOf(event: PointerEvent): ViewportPoint {
  return { x: event.clientX, y: event.clientY };
}

/** 宿主自己的取消条件与主窗口指针；返回拆除函数。 */
function armHostWatchers(dragId: string, input: BeginPluginChipDragInput): () => void {
  const cancel = (reason: string) => cancelPluginChipDrag(dragId, reason);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === PLUGIN_CHIP_DRAG_CANCEL_KEY) cancel(PLUGIN_CHIP_DRAG_CANCEL_REASON.ESCAPE);
  };
  // 焦点从主窗口移进插件 iframe 也会触发 blur；只有整个文档都没焦点才算窗口失焦。
  const onBlur = () =>
    setTimeout(() => {
      if (!document.hasFocus()) cancel(PLUGIN_CHIP_DRAG_CANCEL_REASON.BLUR);
    });
  const onVisibility = () => {
    if (document.visibilityState === "hidden") cancel(PLUGIN_CHIP_DRAG_CANCEL_REASON.HIDDEN);
  };
  const onMove = (event: PointerEvent) => {
    // 按键已经松开却没收到 up（松在窗口外）：按取消处理，不猜落点。
    if (event.buttons === 0) cancel(PLUGIN_CHIP_DRAG_CANCEL_REASON.RELEASED);
    else movePluginChipDrag(dragId, pointOf(event));
  };
  const onUp = (event: PointerEvent) => void endPluginChipDrag(dragId, pointOf(event));
  const nativePointer = input.source === "surface";
  const timeout = setTimeout(
    () => cancel(PLUGIN_CHIP_DRAG_CANCEL_REASON.TIMEOUT),
    PLUGIN_CHIP_DRAG_MAX_MS,
  );
  const isAlive = input.isSourceAlive;
  const liveness = isAlive
    ? setInterval(() => {
        if (!isAlive()) cancel(PLUGIN_CHIP_DRAG_CANCEL_REASON.UNMOUNTED);
      }, PLUGIN_CHIP_DRAG_LIVENESS_POLL_MS)
    : null;
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onBlur);
  document.addEventListener("visibilitychange", onVisibility);
  if (nativePointer) {
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
  }
  return () => {
    clearTimeout(timeout);
    if (liveness) clearInterval(liveness);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onBlur);
    document.removeEventListener("visibilitychange", onVisibility);
    if (nativePointer) {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
    }
  };
}

export function beginPluginChipDrag(input: BeginPluginChipDragInput): void {
  if (active)
    settle(active, { inserted: false, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.SUPERSEDED });
  // 上一次 Esc 可能停在「已取消」上（松手落在 iframe，主窗口没收到 pointerup）。
  resetChatDropCancel();
  const preview = createPluginChipDragPreview();
  const drag: ActiveDrag = {
    dragId: input.dragId,
    draft: input.draft,
    source: input.source,
    preview,
    onSettled: input.onSettled,
    dispose: () => {},
  };
  active = drag;
  drag.dispose = armHostWatchers(input.dragId, input);
  if (input.decl) {
    preview.show(input.decl);
    return;
  }
  if (input.decl === null) return;
  void findPluginChipDecl(input.draft.pluginId, input.draft.chipId)
    .then((decl) => {
      if (decl && active === drag) preview.show(decl);
    })
    .catch((error: unknown) =>
      logger.warn(`${PLUGIN_CHIP_DRAG_LOG_TAG} decl lookup failed`, error),
    );
}

/** `point` 为 null = 指针不在主窗口内：撤高亮、不画预览。 */
export function movePluginChipDrag(dragId: string, point: ViewportPoint | null): void {
  const drag = matches(dragId);
  if (!drag) return;
  if (!point) {
    clearChatDropHover();
    drag.preview.moveTo(null);
    return;
  }
  hoverPluginChipTargetAt(point.x, point.y);
  drag.preview.moveTo(point);
}

export function endPluginChipDrag(
  dragId: string,
  point: ViewportPoint | null,
): { inserted: boolean } {
  const drag = matches(dragId);
  if (!drag) return { inserted: false };
  const inserted = point ? deliverPluginChipToChatAt(point.x, point.y, drag.draft) : false;
  settle(
    drag,
    inserted ? { inserted } : { inserted, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.NO_TARGET },
  );
  return { inserted };
}

export function cancelPluginChipDrag(dragId: string, reason: string): void {
  const drag = matches(dragId);
  if (drag) settle(drag, { inserted: false, reason });
}

/** 这个 drag_id 的会话是否还在（没结束、没过期、没被取消）。 */
export function isPluginChipDragActive(dragId: string): boolean {
  return matches(dragId) !== null;
}
