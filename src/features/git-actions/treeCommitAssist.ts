/**
 * 文件树右键「让 Agent 提交」：把右键的文件 / 目录下有 Git 改动的文件交给 Agent，
 * 写进聚焦分屏的对话输入框或旁边新开的对话（不自动发送）。
 */
import type { GitChangeKind } from "../../generated/commands";
import { useChatStore } from "../../stores/chatStore";
import { chatGroupActiveId } from "../../stores/chatActions/chatGroupActions";
import { useGitStore } from "../../stores/gitStore";
import { useComposerInsertRegistry } from "../chat/composerInsert";
import { errorNotice, rootKey } from "./gitActionsNotice";
import { useGitActionsStore } from "./gitActionsStore";
import { type AssistTarget, handCommitToAgent } from "./gitAssist";

function normalize(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

/** `changedByPath` 里等于这些路径或位于它们之下的改动文件（保持宿主路径原样）。 */
export function changedFilesUnder(
  changedByPath: Readonly<Record<string, GitChangeKind>>,
  paths: readonly string[],
): string[] {
  const targets = paths.map(normalize);
  return Object.keys(changedByPath).filter((key) => {
    const norm = normalize(key);
    return targets.some((target) => norm === target || norm.startsWith(`${target}/`));
  });
}

export function useHasChangesUnder(paths: readonly string[]): boolean {
  return useGitStore((s) => changedFilesUnder(s.changedByPath, paths).length > 0);
}

/** 聚焦分屏里已挂载输入框的对话；没有时退到任意一个已挂载的。 */
export function focusedComposerThreadId(): string | null {
  const chat = useChatStore.getState();
  const ids = useComposerInsertRegistry.getState().ids;
  const focused = chat.focusedChatGroupId ? chatGroupActiveId(chat, chat.focusedChatGroupId) : null;
  if (focused && ids[focused]) return focused;
  if (chat.activeThreadId && ids[chat.activeThreadId]) return chat.activeThreadId;
  return Object.keys(ids)[0] ?? null;
}

export type TreeAssistWhere = "compose" | "new";

/** 多个仓库的文件混在一起时只取第一个仓库的，宿主按单个仓库根收集背景。 */
export function agentCommitFromTree(paths: readonly string[], where: TreeAssistWhere): void {
  const git = useGitStore.getState();
  const files = changedFilesUnder(git.changedByPath, paths);
  const root = files.length > 0 ? git.repoRootForPath(files[0]) : null;
  if (!root) return;
  const sameRepo = files.filter((file) => {
    const fileRoot = git.repoRootForPath(file);
    return fileRoot !== null && rootKey(fileRoot) === rootKey(root);
  });
  const threadId = where === "compose" ? focusedComposerThreadId() : null;
  const target: AssistTarget = threadId ? { kind: "compose", threadId } : { kind: "new" };
  handCommitToAgent(root, sameRepo, "", target).catch((error: unknown) =>
    useGitActionsStore.setState({ notice: errorNotice(error) }),
  );
}
