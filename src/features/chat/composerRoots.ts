/**
 * 各对话输入框的 DOM 根节点登记：需要读输入框里实际内容的功能（例如 HTML 注释按已有 chip
 * 计数、接编号）从这里按 thread 取，不必经过 React 状态。由 `useComposerInsertTarget` 维护。
 *
 * 登记的是取值函数而不是节点：输入框 DOM 可能在登记之后才挂到 ref 上。
 */
type RootGetter = () => HTMLElement | null;

const roots = new Map<string, RootGetter>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function registerComposerRoot(threadId: string, getRoot: RootGetter): () => void {
  roots.set(threadId, getRoot);
  notify();
  return () => {
    if (roots.get(threadId) !== getRoot) return;
    roots.delete(threadId);
    notify();
  };
}

/** 对话输入框的可编辑根节点；输入框没挂载时为 null。 */
export function composerRootOf(threadId: string): HTMLElement | null {
  return roots.get(threadId)?.() ?? null;
}

/** 当前所有已挂载的输入框根节点。 */
export function allComposerRoots(): HTMLElement[] {
  return Array.from(roots.values()).flatMap((getRoot) => {
    const root = getRoot();
    return root ? [root] : [];
  });
}

/** 输入框挂载 / 卸载时回调；返回取消订阅。 */
export function subscribeComposerRoots(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
