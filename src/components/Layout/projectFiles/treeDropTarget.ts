/** 文件夹行 / 目录包装节点上的落点标记（值为目录绝对路径）。 */
export const TREE_DIR_PATH_ATTR = "data-dir-path";

/** 文件树可滚动列表容器，OS 拖入未命中具体文件夹时作为根目录高亮回退。 */
export const TREE_LIST_ATTR = "data-file-tree-list";

/** 悬停文件夹后自动展开的等待时间（ms），对齐 VS Code 资源管理器。 */
export const TREE_DROP_EXPAND_DELAY_MS = 500;

/** OS / 树内拖拽落点：目标目录 + 用于内描边高亮的行元素。 */
export interface OsDropTarget {
  destDir: string;
  hiliteEl: Element | null;
}

/**
 * 把命中元素上的目录节点收敛成「要高亮的那一行」。
 * 目录包装 div 包着子树，高亮应落在行按钮而不是整块子树。
 */
export function dropHiliteElement(
  dirEl: Element | null,
  listFallback: Element | null,
): Element | null {
  if (!dirEl) return listFallback;
  if (dirEl.tagName === "BUTTON") return dirEl;
  return dirEl.querySelector(":scope > button") ?? dirEl;
}

/**
 * 按指针命中解析 OS 拖入落点：命中 `[data-dir-path]`（含其内部文件行）→ 该目录；
 * 否则回退到面板根目录，高亮列表容器。
 * 命中不在面板内则返回 null。
 */
export function resolveOsDropTarget(
  hit: Element | null,
  panel: Element | null,
  rootPath: string,
): OsDropTarget | null {
  if (!hit || !panel?.contains(hit)) return null;
  const listEl = panel.querySelector(`[${TREE_LIST_ATTR}]`);
  const dirEl = hit.closest(`[${TREE_DIR_PATH_ATTR}]`);
  const destDir = dirEl?.getAttribute(TREE_DIR_PATH_ATTR);
  if (destDir) {
    return { destDir, hiliteEl: dropHiliteElement(dirEl, listEl) };
  }
  return { destDir: rootPath, hiliteEl: listEl ?? panel };
}

type DropHoverListener = (dir: string | null) => void;

const hoverListeners = new Set<DropHoverListener>();
let hoverTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDir: string | null = null;

function emitDropHover(dir: string | null): void {
  hoverListeners.forEach((listener) => listener(dir));
}

/** 订阅「悬停足够久后应展开的目录」。返回注销函数。 */
export function subscribeTreeDropHover(listener: DropHoverListener): () => void {
  hoverListeners.add(listener);
  return () => {
    hoverListeners.delete(listener);
  };
}

/**
 * 记录当前拖拽悬停的目标目录。同一路径不重置计时；换路径则重新等待；
 * `null` 取消待展开（离开面板 / 松手），已展开的节点不因此折叠。
 */
export function noteTreeDropHover(dir: string | null): void {
  if (!dir) {
    pendingDir = null;
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    emitDropHover(null);
    return;
  }
  if (dir === pendingDir) return;
  pendingDir = dir;
  if (hoverTimer) clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    emitDropHover(dir);
  }, TREE_DROP_EXPAND_DELAY_MS);
}

/** 拖拽结束或离开窗口时清掉待展开。 */
export function clearTreeDropHover(): void {
  noteTreeDropHover(null);
}
