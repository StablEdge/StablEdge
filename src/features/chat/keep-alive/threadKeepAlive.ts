/**
 * 阶段 5：对话标签保活上限。
 *
 * 非活动标签默认保持挂载（切换即时、草稿 DOM 不丢），但每个标签都留着一整页历史的
 * React 树与 DOM，开得越多内存与样式重算越重。每栏只保留最近激活的
 * `CHAT_KEEP_ALIVE_MAX` 个后台标签，其余卸载；以下几类不卸载：
 * - 正在流式输出：流式贴底、用户气泡置顶都依赖挂载着的视图；
 * - 有排队消息：排队消息靠视图里"流式 → 空闲"那一跳发出，卸载就停住了；
 * - 输入框有还没落定的附件（正在复制文件、粘贴的图或长文本还没存盘）：存盘结果要写回挂着的
 *   chip，卸载就丢了。
 * 普通草稿（正文、已存盘的附件 chip、引用）不再拦住卸载：输入框每次变化都记进
 * `draft/composerDraftStore`，重新挂载时从那里还原。
 * 卸载前的视口（是否跟随底部、首个可见轮次与偏移）记在这里，重新挂载时还原。
 */

/**
 * 每栏除活动标签外最多保持挂载的后台标签数。每个挂着的标签都占着一页历史的 React 树与 DOM，
 * 并拦住该对话全量历史的释放；长对话内存优化（用户 11-18 拍板）从 3 降到 2。
 */
export const CHAT_KEEP_ALIVE_MAX = 2;

/** 把刚激活的标签提到最前，并去掉已关闭的标签。 */
export function touchRecent(
  recent: readonly string[],
  activeId: string | null,
  tabIds: readonly string[],
) {
  const open = new Set(tabIds);
  const next = recent.filter((id) => id !== activeId && open.has(id));
  if (activeId) next.unshift(activeId);
  return next;
}

/** 本栏应挂载的标签：活动标签、最近激活的 `max` 个后台标签、以及 `pinned` 判定不可卸载的标签。 */
export function selectMountedThreads(
  threadIds: readonly string[],
  activeId: string | null,
  recent: readonly string[],
  pinned: (threadId: string) => boolean,
  max = CHAT_KEEP_ALIVE_MAX,
): Set<string> {
  const mounted = new Set<string>();
  if (activeId) mounted.add(activeId);
  const candidates = new Set(threadIds);
  let kept = 0;
  for (const id of recent) {
    if (kept >= max) break;
    if (id === activeId || !candidates.has(id)) continue;
    mounted.add(id);
    kept += 1;
  }
  for (const id of threadIds) if (!mounted.has(id) && pinned(id)) mounted.add(id);
  return mounted;
}

const threadsWithPendingComposer = new Set<string>();

/**
 * 输入框里是否有还没落定的附件：正在复制文件，或有还没存盘、没有路径的占位附件。
 * 只有这种草稿还原不了（草稿里的无路径 chip 还原时会被丢掉），要拦住卸载。
 */
export function composerHasPendingAttachments(
  copyingFiles: boolean,
  attachedFiles: readonly { path: string }[],
): boolean {
  return copyingFiles || attachedFiles.some((file) => !file.path);
}

/** 对话视图登记自己的输入框是否有还没落定的附件（见 {@link composerHasPendingAttachments}）。 */
export function markThreadComposerPending(threadId: string, pending: boolean) {
  if (pending) threadsWithPendingComposer.add(threadId);
  else threadsWithPendingComposer.delete(threadId);
}

export function threadComposerPending(threadId: string): boolean {
  return threadsWithPendingComposer.has(threadId);
}

export interface ThreadViewportSnapshot {
  /** 离开时是否停在底部跟随。 */
  following: boolean;
  /** 视口内首个可见轮次；跟随底部时不需要。 */
  anchorRoundId: string | null;
  /** 该轮顶边相对滚动容器顶边的偏移（px，可为负）。 */
  anchorOffset: number;
}

const viewportByThread = new Map<string, ThreadViewportSnapshot>();

export function saveThreadViewport(threadId: string, snapshot: ThreadViewportSnapshot) {
  viewportByThread.set(threadId, snapshot);
}

/** 取出并清掉快照：只在重新挂载的第一次布局里用一次。 */
export function takeThreadViewport(threadId: string): ThreadViewportSnapshot | undefined {
  const snapshot = viewportByThread.get(threadId);
  viewportByThread.delete(threadId);
  return snapshot;
}

/** 视口内首个可见轮次（`[data-round-id]`）及其顶边偏移。 */
export function readViewportAnchor(
  container: HTMLElement,
): { roundId: string; offset: number } | null {
  const top = container.getBoundingClientRect().top;
  for (const row of container.querySelectorAll<HTMLElement>("[data-round-id]")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= top) continue;
    const roundId = row.dataset.roundId;
    return roundId ? { roundId, offset: rect.top - top } : null;
  }
  return null;
}

/** 把锚点轮次放回记录的偏移处；锚点不在 DOM 里时返回 false。 */
export function restoreViewportAnchor(
  container: HTMLElement,
  roundId: string,
  offset: number,
): boolean {
  const row = [...container.querySelectorAll<HTMLElement>("[data-round-id]")].find(
    (element) => element.dataset.roundId === roundId,
  );
  if (!row) return false;
  const delta = row.getBoundingClientRect().top - container.getBoundingClientRect().top - offset;
  container.scrollTop += delta;
  return true;
}
