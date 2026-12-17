/**
 * 新建项目之后的落点（设计稿 §2）：
 * - 只创建：侧栏里的新项目标题闪一下（复用跳转落点高亮），告诉用户它落在哪；
 * - 打开已有项目：切到它最近的一条对话，没有对话就新建一条，让它成为当前项目。
 */
import type { Thread } from "../../entities/chat/types";
import {
  SIDEBAR_DROP_KIND,
  SIDEBAR_DROP_KIND_ATTR,
  SIDEBAR_DROP_WORKSPACE_ATTR,
} from "../chat/sidebarFolders/sidebarDropTarget";
import { JUMP_HIGHLIGHT_MS } from "../jump-highlight/constants";
import { markJumpHighlight } from "../jump-highlight/jumpHighlight";

/** 项目里最近更新的那条对话；没有返回 null。 */
export function latestThreadInProject(
  threads: readonly Thread[],
  workspaceUuid: string,
): string | null {
  let latest: Thread | null = null;
  for (const thread of threads) {
    if (thread.workspaceUuid !== workspaceUuid) continue;
    if (!latest || thread.updatedAt > latest.updatedAt) latest = thread;
  }
  return latest?.id ?? null;
}

/** 侧栏项目标题行（带「移回根层」落点标记的那一行）。 */
function projectHeaderSelector(workspaceUuid: string): string {
  return `[${SIDEBAR_DROP_KIND_ATTR}="${SIDEBAR_DROP_KIND.root}"][${SIDEBAR_DROP_WORKSPACE_ATTR}="${workspaceUuid}"]`;
}

/**
 * 等下一帧（项目清单刷新后侧栏才渲染出新行）再闪新项目的标题行；找不到（侧栏收起、
 * 在设置页）就不闪。返回取消函数。
 */
export function revealCreatedProject(workspaceUuid: string, doc: Document = document): () => void {
  const win = doc.defaultView;
  if (!win) return () => {};
  let clear: (() => void) | null = null;
  let timer = 0;
  const frame = win.requestAnimationFrame(() => {
    const row = doc.querySelector<HTMLElement>(projectHeaderSelector(workspaceUuid));
    if (!row) return;
    clear = markJumpHighlight([row]);
    timer = win.setTimeout(() => clear?.(), JUMP_HIGHLIGHT_MS);
  });
  return () => {
    win.cancelAnimationFrame(frame);
    win.clearTimeout(timer);
    clear?.();
  };
}
