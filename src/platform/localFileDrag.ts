/**
 * 应用内文件拖拽（项目文件树为拖拽源）。
 *
 * 背景：Tauri v2 默认 `dragDropEnabled: true`，WebView2 会拦截原生拖放，导致
 * **页面内 HTML5 `drop` 事件不触发**。因此这里不用 HTML5 DnD，而是用纯指针
 * 事件（pointermove/pointerup）自实现拖拽：拖拽源记录一个或多个路径并跟随
 * 光标显示幽灵标签，松手时按光标位置命中落点。
 *
 * 支持三类落点（互斥，按命中优先级判定）：
 * 1. 聊天输入卡片（`[data-local-file-dropzone]`）→ 把路径作为附件交给聊天
 *    drop 目标（{@link registerChatDropTarget}）；
 * 2. 插件工作区面板 → 把路径交给面板摆渡进插件 blob 存储
 *    （{@link registerPluginPaneDropTarget}）。面板内容是 iframe，会吞掉指针
 *    事件，所以拖拽开始时经 `setDragging(true)` 通知面板盖一层透明遮罩，
 *    命中判定用面板元素的外接矩形；
 * 3. 文件树内的文件夹行 / 根目录 → 移动（{@link registerTreeMoveTarget}），
 *    落点由树侧解析（目录绝对路径），并对命中元素加内描边高亮；悬停文件夹
 *    足够久后由树侧自动展开（与 OS 拖入共用）。
 *
 * 移动的"是否确认 / 实际执行"由树侧的 `onMove` 负责（弹确认框后再调命令），
 * 本模块只做命中路由与视觉反馈，不直接触达文件系统。
 *
 * 聊天 drop 目标同时接收"工作区对象引用"（对话 / 网页 / 子代理，见
 * `contextReferenceDrag.ts` 与编辑器标签拖拽），本模块导出命中判定 / 投递 / 幽灵标签
 * 等底座供它们复用，避免三套拖拽各自实现一遍。聊天目标的登记与按栏路由见
 * `chatDropTargets.ts`，这里原样转出。
 */
import { hoverChatTarget, setChatDropActive, takeChatTargetAt } from "./chatDropTargets";

export {
  LOCAL_FILE_DROPZONE_ATTR,
  deliverPathsToChat,
  deliverReferencesToChat,
  isOverChatDropzone,
  nativeChatDropTarget,
  registerChatDropTarget,
  setChatDropActive,
  type ChatDropTarget,
} from "./chatDropTargets";

/** 进入拖拽前的位移阈值（px），小于它视为点击而非拖拽。 */
export const DRAG_THRESHOLD_PX = 5;

/** 幽灵标签相对光标的偏移（px），避免遮住光标命中点。 */
export const GHOST_CURSOR_OFFSET_PX = 12;

/** 幽灵标签样式（一处声明的呈现单元，不内联于拖拽逻辑）。 */
const GHOST_STYLE = [
  "position:fixed",
  "z-index:9999",
  "pointer-events:none",
  "padding:4px 8px",
  "border-radius:6px",
  "font-size:12px",
  "max-width:220px",
  "overflow:hidden",
  "white-space:nowrap",
  "text-overflow:ellipsis",
  "background:rgba(59,130,246,0.95)",
  "color:#fff",
  "box-shadow:0 2px 8px rgba(0,0,0,0.25)",
].join(";");

/** 插件面板 drop 目标：一块面板注册一个，卸载时注销。 */
export interface PluginPaneDropTarget {
  /** 面板根元素；命中判定用它的外接矩形（iframe 会吞指针事件，不能用 elementFromPoint）。 */
  element: HTMLElement;
  /** 这批路径是否在清单声明的接受范围内；返回 false 则本次拖拽跳过该面板。 */
  accepts: (paths: string[]) => boolean;
  /** 松手落在面板内：交付这些宿主侧路径（面板负责摆渡，路径不进插件）。 */
  onDrop: (paths: string[]) => void;
  /** 光标是否悬停在面板上（用于高亮）。 */
  setActive: (active: boolean) => void;
  /** 应用内拖拽开始/结束。面板据此盖上/撤掉透明遮罩，让指针事件到得了宿主文档。 */
  setDragging: (dragging: boolean) => void;
}

const pluginTargets = new Set<PluginPaneDropTarget>();

/** 注册插件面板 drop 目标；返回注销函数。 */
export function registerPluginPaneDropTarget(target: PluginPaneDropTarget): () => void {
  pluginTargets.add(target);
  return () => {
    pluginTargets.delete(target);
  };
}

function pluginTargetAt(targets: PluginPaneDropTarget[], x: number, y: number) {
  return targets.find((target) => {
    const rect = target.element.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  });
}

/** 树内移动落点解析结果：目标目录绝对路径 + 用于高亮的命中元素。 */
export interface TreeMoveDest {
  destDir: string;
  /** 命中的可高亮元素（文件夹行 / 根列表容器）；null 表示无高亮但仍可落。 */
  el: Element | null;
}

interface TreeMoveTarget {
  /** 解析光标处的移动落点；不在文件树内返回 null。 */
  resolveDest: (x: number, y: number) => TreeMoveDest | null;
  /** 松手落在合法落点：把这些源路径移动到 destDir（由树侧弹确认后执行）。 */
  onMove: (paths: string[], destDir: string) => void;
}

const treeTargets = new Set<TreeMoveTarget>();

/** 注册文件树移动 drop 目标；返回注销函数。 */
export function registerTreeMoveTarget(target: TreeMoveTarget): () => void {
  treeTargets.add(target);
  return () => {
    treeTargets.delete(target);
  };
}

type TreeHoverDirFn = (dir: string | null) => void;
const treeHoverDirFns = new Set<TreeHoverDirFn>();

/**
 * 树内拖拽悬停目录回调（延迟展开由文件树侧实现）。
 * OS 拖入走 `tauri://drag-over`，不经过本模块。
 */
export function registerTreeHoverDir(fn: TreeHoverDirFn): () => void {
  treeHoverDirFns.add(fn);
  return () => {
    treeHoverDirFns.delete(fn);
  };
}

function emitTreeHoverDir(dir: string | null): void {
  treeHoverDirFns.forEach((fn) => fn(dir));
}

function treeTargetAt(x: number, y: number) {
  for (const target of treeTargets) {
    const dest = target.resolveDest(x, y);
    if (dest) return { target, dest };
  }
  return null;
}

/** 落点高亮：内描边（brand-500），与幽灵标签同色，避免依赖 Tailwind 动态类。 */
const DROP_HILITE_SHADOW = "inset 0 0 0 2px rgb(59 130 246)";
let hilitedEl: HTMLElement | null = null;
let hilitedPrevShadow = "";

function setDropHilite(el: Element | null): void {
  const next = (el as HTMLElement) ?? null;
  if (hilitedEl === next) return;
  if (hilitedEl) hilitedEl.style.boxShadow = hilitedPrevShadow;
  hilitedEl = next;
  if (hilitedEl) {
    hilitedPrevShadow = hilitedEl.style.boxShadow;
    hilitedEl.style.boxShadow = DROP_HILITE_SHADOW;
  }
}

/** OS 拖入与树内移动共用的文件夹行高亮。 */
export function setTreeDropHilite(el: Element | null): void {
  setDropHilite(el);
}

/** 当前高亮行是否落在该面板内（多面板 drag-over 时只清自己的高亮）。 */
export function isTreeDropHiliteInside(panel: Element | null): boolean {
  return !!panel && !!hilitedEl && panel.contains(hilitedEl);
}

/** 若高亮行属于该面板则撤掉，避免误清其它列的落点。 */
export function clearTreeDropHiliteIfInside(panel: Element | null): void {
  if (isTreeDropHiliteInside(panel)) setDropHilite(null);
}

/** 跟随光标的幽灵标签（拖拽源共用；调用方负责 `remove()`）。 */
export function createGhost(label: string): HTMLDivElement {
  const ghost = document.createElement("div");
  ghost.textContent = label;
  ghost.style.cssText = GHOST_STYLE;
  document.body.appendChild(ghost);
  return ghost;
}

/**
 * 在指针按下时开始一次应用内文件拖拽（一个或多个路径）。仅当位移超过阈值
 * 才真正进入拖拽，因此不影响点击/右键。拖拽源应同时 `draggable={false}`
 * 禁用原生 DnD。
 *
 * 落点路由（每次 move 重算，松手按最终光标位置判定，互斥）：
 * - 在聊天 dropzone 内 → 交给聊天 drop 目标（附件）；
 * - 否则在文件树落点内 → 高亮并交给树移动目标（移动，含确认由树侧负责）。
 */
export function startLocalFileDrag(
  paths: string[],
  startX: number,
  startY: number,
  options: { label?: string; onDragStart?: () => void } = {},
): void {
  if (paths.length === 0) return;
  let dragging = false;
  let ghost: HTMLDivElement | null = null;
  const firstName = paths[0].split(/[\\/]/).filter(Boolean).pop() || paths[0];
  const label = options.label ?? (paths.length > 1 ? `${paths.length} 项` : firstName);
  // 拖拽开始时定格参与的插件面板：接受范围来自签名清单，拖拽途中不会变。
  let eligiblePluginTargets: PluginPaneDropTarget[] = [];

  const moveGhost = (x: number, y: number) => {
    if (ghost) {
      ghost.style.left = `${x + GHOST_CURSOR_OFFSET_PX}px`;
      ghost.style.top = `${y + GHOST_CURSOR_OFFSET_PX}px`;
    }
  };

  const onMove = (ev: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      ghost = createGhost(label);
      document.body.style.userSelect = "none";
      window.getSelection?.()?.removeAllRanges();
      eligiblePluginTargets = [...pluginTargets].filter((target) => target.accepts(paths));
      eligiblePluginTargets.forEach((target) => target.setDragging(true));
      options.onDragStart?.();
    }
    moveGhost(ev.clientX, ev.clientY);

    const chatHit = hoverChatTarget(ev.clientX, ev.clientY);
    if (chatHit) {
      chatHit.setActive(true);
      eligiblePluginTargets.forEach((target) => target.setActive(false));
      setDropHilite(null);
      emitTreeHoverDir(null);
      return;
    }
    const pluginHit = pluginTargetAt(eligiblePluginTargets, ev.clientX, ev.clientY) ?? null;
    eligiblePluginTargets.forEach((target) => target.setActive(target === pluginHit));
    if (pluginHit) {
      setDropHilite(null);
      emitTreeHoverDir(null);
      return;
    }
    const treeHit = treeTargetAt(ev.clientX, ev.clientY);
    setDropHilite(treeHit?.dest.el ?? null);
    emitTreeHoverDir(treeHit?.dest.destDir ?? null);
  };

  const onUp = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    document.body.style.userSelect = "";
    ghost?.remove();
    setChatDropActive(false);
    eligiblePluginTargets.forEach((target) => {
      target.setActive(false);
      target.setDragging(false);
    });
    setDropHilite(null);
    emitTreeHoverDir(null);
    if (!dragging) return;
    const chatHit = takeChatTargetAt(ev.clientX, ev.clientY);
    if (chatHit) {
      chatHit.onDrop(paths);
      return;
    }
    const pluginHit = pluginTargetAt(eligiblePluginTargets, ev.clientX, ev.clientY);
    if (pluginHit) {
      pluginHit.onDrop(paths);
      return;
    }
    const treeHit = treeTargetAt(ev.clientX, ev.clientY);
    if (treeHit) treeHit.target.onMove(paths, treeHit.dest.destDir);
  };

  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onUp, true);
}
