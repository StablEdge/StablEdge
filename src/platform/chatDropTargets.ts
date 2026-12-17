/**
 * 聊天 drop 目标的登记与命中路由：应用内指针拖拽（文件树、产物、侧栏对话、标签）与
 * Tauri 原生拖入（资源管理器）共用这一处，落到哪个输入框只在这里决定。
 *
 * 分屏下每一栏可见的输入框各注册一个目标，并带上本栏区域（`region`）：命中的
 * dropzone、原生拖入的落点在哪一栏的区域里，就归哪一栏，高亮随指针实时切换。
 * 聚焦栏（`primary`）只用于没有落点的投递（右键「添加到对话」）和落在各栏之外的原生拖入。
 *
 * 拖拽中按 Esc 或窗口失焦：清掉高亮，本次拖拽不再命中输入框，直到松手。
 *
 * 插件包裹（0.4.6）沿用同一套命中规则，但只有声明了 `onDropPluginChip` 的目标接得住；
 * 其余目标（编辑态气泡、排队编辑框等）对包裹来说等于没命中，也不高亮。
 */
import type { ContextReference } from "../entities/chat";

/** 聊天输入卡片 dropzone 标记：松手命中判定用它。 */
export const LOCAL_FILE_DROPZONE_ATTR = "data-local-file-dropzone";

/** 自己接原生拖入的区域（文件面板、编辑态气泡、排队编辑框）；输入框遇到它让出。 */
export const FS_DROPZONE_ATTR = "data-fs-dropzone";

const CANCEL_KEY = "Escape";

/**
 * 拖进输入框的插件包裹请求，与 `features/chat/plugin-chip` 的 `PluginChipRequest` 同形
 * （platform 不能反向引用 features，两边由类型用例互相赋值核对）。底座只转交，不读字段。
 * `overrides` 对齐生成产物 `PluginChatChipOverrides`：各字段可选且可为 null。
 */
export interface PluginChipDropRequest {
  pluginId: string;
  chipId: string;
  overrides?: {
    label?: string | null;
    ref?: string | null;
    text?: string | null;
    files?: string[] | null;
  };
}

export interface ChatDropTarget {
  /** 松手落在 dropzone 内：交付这些本地路径（支持多选）。 */
  onDrop: (paths: string[]) => void;
  /** 松手落在 dropzone 内：交付工作区对象引用（对话 / 网页 / 子代理）。 */
  onDropReferences?: (refs: ContextReference[]) => void;
  /**
   * 松手落在 dropzone 内：交付插件包裹。同步返回「已命中」，真正放入在后台完成；
   * 缺省 = 本目标不接包裹。
   */
  onDropPluginChip?: (request: PluginChipDropRequest, point: ViewportPoint | null) => boolean;
  /** 拖拽过程中光标是否在本目标上（用于高亮）。 */
  setActive: (active: boolean) => void;
  /**
   * 只接住落在这块元素里的拖放（编辑态气泡）。缺省 = 聊天输入卡片，同时也是无落点
   * 投递（右键「添加到对话」）的默认目标。
   */
  element?: HTMLElement | null;
  /** 输入框所在栏的区域；缺省 = 不分栏（如任务画布的输入框）。 */
  region?: HTMLElement | null;
  /** 是否当无落点投递的默认目标；分屏下只有聚焦栏为 true。缺省 true。 */
  primary?: boolean;
}

export type ViewportPoint = { x: number; y: number };

const chatTargets: ChatDropTarget[] = [];
/** 最近一次命中判定落到的目标；拖拽源先判定再投递，投递时沿用它。 */
let hoveredChatTarget: ChatDropTarget | null = null;
let cancelArmed = false;
let dragCancelled = false;
/** Esc 之后等着复位 dragCancelled 的 pointerup 监听；没有挂起时为 null。 */
let pendingCancelReset: (() => void) | null = null;

/** 注册聊天 drop 目标；返回注销函数。 */
export function registerChatDropTarget(target: ChatDropTarget): () => void {
  chatTargets.push(target);
  return () => {
    const index = chatTargets.indexOf(target);
    if (index >= 0) chatTargets.splice(index, 1);
    if (hoveredChatTarget === target) hoveredChatTarget = null;
  };
}

function isDefaultCandidate(target: ChatDropTarget): boolean {
  return !target.element && target.primary !== false;
}

function lastTarget(match: (target: ChatDropTarget) => boolean): ChatDropTarget | null {
  for (let i = chatTargets.length - 1; i >= 0; i -= 1) {
    if (match(chatTargets[i])) return chatTargets[i];
  }
  return null;
}

function defaultChatTarget(): ChatDropTarget | null {
  return lastTarget(isDefaultCandidate);
}

/** 不分栏的目标（任务画布等）：命中的 dropzone 不在任何一栏里时由它接。 */
function unscopedDefaultTarget(): ChatDropTarget | null {
  return lastTarget((target) => isDefaultCandidate(target) && !target.region);
}

function scopedTargetOf(node: Element): ChatDropTarget | null {
  return chatTargets.find((target) => target.element?.contains(node)) ?? null;
}

function regionTargetOf(node: Element): ChatDropTarget | null {
  return chatTargets.find((target) => !target.element && target.region?.contains(node)) ?? null;
}

type TargetFilter = (target: ChatDropTarget) => boolean;

function chatTargetAt(x: number, y: number, accepts?: TargetFilter): ChatDropTarget | null {
  if (dragCancelled) return null;
  const zone = document.elementFromPoint(x, y)?.closest(`[${LOCAL_FILE_DROPZONE_ATTR}]`);
  if (!zone) return null;
  const target = scopedTargetOf(zone) ?? regionTargetOf(zone) ?? unscopedDefaultTarget();
  // 专属区域（编辑态气泡）先于本栏输入框认领：它不接时不能退回到输入框，否则会插错地方。
  return target && (!accepts || accepts(target)) ? target : null;
}

const acceptsPluginChip: TargetFilter = (target) => !!target.onDropPluginChip;

function clearHighlights(): void {
  chatTargets.forEach((target) => target.setActive(false));
  disarmCancel();
}

function clearChatHover(): void {
  hoveredChatTarget = null;
  clearHighlights();
}

function onCancelKey(event: KeyboardEvent): void {
  if (event.key !== CANCEL_KEY) return;
  dragCancelled = true;
  clearChatHover();
  if (pendingCancelReset) return;
  // 等拖拽源自己的松手处理跑完（可能挂在指针捕获元素上）再复位。
  const reset = () => {
    if (pendingCancelReset === reset) pendingCancelReset = null;
    setTimeout(() => {
      dragCancelled = false;
    });
  };
  pendingCancelReset = reset;
  window.addEventListener("pointerup", reset, { capture: true, once: true });
}

/**
 * 立即撤销 Esc 留下的「本次拖拽已取消」并摘掉挂起的复位监听。插件包裹拖拽开始与结束时调：
 * 在插件 iframe 上松手时主窗口收不到 pointerup，不清的话下一次拖拽松手会一直命不中。
 * 应用内指针拖拽与原生拖入不调它，仍按 pointerup 复位。
 */
export function resetChatDropCancel(): void {
  if (pendingCancelReset) {
    window.removeEventListener("pointerup", pendingCancelReset, { capture: true });
    pendingCancelReset = null;
  }
  dragCancelled = false;
}

function armCancel(): void {
  if (cancelArmed) return;
  cancelArmed = true;
  window.addEventListener("keydown", onCancelKey, true);
  window.addEventListener("blur", clearChatHover);
}

function disarmCancel(): void {
  if (!cancelArmed) return;
  cancelArmed = false;
  window.removeEventListener("keydown", onCancelKey, true);
  window.removeEventListener("blur", clearChatHover);
}

/** 按光标位置重算悬停目标；换了目标就撤掉旧目标的高亮。 */
export function hoverChatTarget(
  x: number,
  y: number,
  accepts?: TargetFilter,
): ChatDropTarget | null {
  const next = chatTargetAt(x, y, accepts);
  if (hoveredChatTarget && hoveredChatTarget !== next) hoveredChatTarget.setActive(false);
  hoveredChatTarget = next;
  if (next) armCancel();
  else disarmCancel();
  return next;
}

/** 松手：按最终光标位置取目标并结束这次悬停。 */
export function takeChatTargetAt(
  x: number,
  y: number,
  accepts?: TargetFilter,
): ChatDropTarget | null {
  const target = hoverChatTarget(x, y, accepts);
  hoveredChatTarget = null;
  disarmCancel();
  return target;
}

function takeChatTarget(): ChatDropTarget | null {
  const target = hoveredChatTarget ?? defaultChatTarget();
  hoveredChatTarget = null;
  disarmCancel();
  return target;
}

/** 光标是否落在聊天 dropzone 内（且有接得住的聊天 drop 目标）。 */
export function isOverChatDropzone(x: number, y: number): boolean {
  return !!hoverChatTarget(x, y);
}

/**
 * 聊天 dropzone 高亮开关（供外部拖拽源在 move / 结束时调用）。关掉时保留悬停目标：
 * 拖拽源常在松手时先关高亮、再投递，投递要落在刚才悬停的那一栏。
 */
export function setChatDropActive(active: boolean): void {
  if (!active) {
    clearHighlights();
    return;
  }
  (hoveredChatTarget ?? defaultChatTarget())?.setActive(true);
}

/** 把本地路径投递给聊天 drop 目标；未注册返回 false。 */
export function deliverPathsToChat(paths: string[]): boolean {
  const target = takeChatTarget();
  if (!target || paths.length === 0) return false;
  target.onDrop(paths);
  return true;
}

/** 把工作区对象引用投递给聊天 drop 目标；未注册或目标不接收引用返回 false。 */
export function deliverReferencesToChat(refs: ContextReference[]): boolean {
  const target = takeChatTarget();
  if (!target?.onDropReferences || refs.length === 0) return false;
  target.onDropReferences(refs);
  return true;
}

/** 插件包裹拖拽中：按指针重算悬停目标并点亮它；不接包裹的目标不点亮。 */
export function hoverPluginChipTargetAt(x: number, y: number): boolean {
  const target = hoverChatTarget(x, y, acceptsPluginChip);
  target?.setActive(true);
  return !!target;
}

/** 拖拽结束或指针离开主窗口：撤掉高亮与悬停目标。 */
export function clearChatDropHover(): void {
  clearChatHover();
}

/**
 * 松手：把插件包裹交给指针所在那一栏的输入框。没命中、目标不接包裹、目标拒绝都返回 false。
 * 主窗口内拖拽与独立窗口拖拽都在松手时调它。
 */
export function deliverPluginChipToChatAt(
  x: number,
  y: number,
  request: PluginChipDropRequest,
): boolean {
  const target = takeChatTargetAt(x, y, acceptsPluginChip);
  target?.setActive(false);
  if (!target?.onDropPluginChip) return false;
  return target.onDropPluginChip(request, { x, y });
}

/**
 * 原生拖入（资源管理器）此刻归哪个目标：落在编辑态气泡等专属区域 → 该区域；落在别的
 * 自接区域（文件面板）→ 无；落在某一栏 → 那一栏；其余位置或没有坐标 → 聚焦栏。
 */
export function nativeChatDropTarget(point: ViewportPoint | null): ChatDropTarget | null {
  const el = point ? document.elementFromPoint(point.x, point.y) : null;
  if (!el) return defaultChatTarget();
  const scoped = scopedTargetOf(el);
  if (scoped) return scoped;
  if (el.closest(`[${FS_DROPZONE_ATTR}]`)) return null;
  return regionTargetOf(el) ?? defaultChatTarget();
}
