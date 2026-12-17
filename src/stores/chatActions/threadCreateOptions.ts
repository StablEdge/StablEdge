/**
 * `createThread` 的选项类型与标题归一（叶子模块）。
 *
 * 从 `threadCreateAction.ts` 下沉出来：`chatState.ts` 只要类型，若直接从动作文件取，
 * 会经动作文件反向引回 `chatState`，形成模块环。本文件只依赖 `threadConstants`，
 * 不得再 import 任何 store / action。
 */
import { DEFAULT_THREAD_TITLE, THREAD_TITLE_MAX_LENGTH } from "./threadConstants";

/** `createThread` 的第三个参数；省略时与以前完全一致（默认标题、切过去）。 */
export interface CreateThreadOptions {
  /** false：只在当前栏开标签，不切走用户正在看的对话、不同步工作区。默认 true。 */
  activate?: boolean;
  /** 初始标题（截到 `THREAD_TITLE_MAX_LENGTH`）；空白或省略用默认标题。 */
  title?: string;
}

/** 新对话的初始标题：去掉首尾空白后截到上限；为空时用默认标题。 */
export function resolveCreateThreadTitle(options: CreateThreadOptions | undefined): string {
  const title = options?.title?.trim().slice(0, THREAD_TITLE_MAX_LENGTH);
  return title || DEFAULT_THREAD_TITLE;
}
