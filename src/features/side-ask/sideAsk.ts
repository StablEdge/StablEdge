import { useEffect, type RefObject } from "react";
import { create } from "zustand";
import { useChatStore } from "../../stores/chatStore";
import { CHAT_GROUPS_MAX, chatGroupActiveId } from "../../stores/chatActions/chatGroupActions";
import {
  composerNodes,
  isComposerContentEmpty,
  type ComposerContent,
} from "../chat/composerContent";
import type { CapturedExcerpt } from "./captureExcerpt";
import { createExcerptChip } from "./excerptChip";

/**
 * 新对话输入框要写入的内容：对话片段用引用 chip（模型凭 thread/segment 回查原文）；
 * 文件等非对话来源写入文件行范围引用块，定位不到行号时写入已拼好的引用文字。
 */
export type SideAskSeed =
  | { kind: "excerpt"; excerpt: CapturedExcerpt }
  | { kind: "content"; content: ComposerContent };

interface SideAskState {
  /** 由「在旁边的对话框提问」开出的对话；空态标题据此换成围绕引用提问的版本。 */
  threadIds: Record<string, true>;
  /** 等新对话输入框挂载后写入的内容。 */
  pending: Record<string, SideAskSeed>;
}

export const useSideAskStore = create<SideAskState>(() => ({ threadIds: {}, pending: {} }));

/** 还能再开一个对话分屏；满了以后「旁边提问」改为在已有分屏里新开对话标签。 */
export function useCanSplitAside(): boolean {
  return useChatStore((s) => s.chatGroups.length < CHAT_GROUPS_MAX);
}

/**
 * 新对话开在哪：以 `threadId` 所在的分屏为基准（为空时用聚焦的分屏）。
 * - beside：在它右侧新开分屏；分屏已满时在相邻分屏里新开对话标签，不挡住原对话。
 * - into：直接在它所在的分屏新开对话标签（分屏已满、用户选定了分屏时）。
 */
export interface SidePanePlacement {
  threadId?: string | null;
  mode?: "beside" | "into";
}

export function useIsSideAskThread(threadId: string | null | undefined): boolean {
  return useSideAskStore((s) => Boolean(threadId && s.threadIds[threadId]));
}

/** 引用被用户从输入框删掉后撤销标记：空态标题退回默认欢迎语。 */
export function clearSideAskThread(threadId: string): void {
  useSideAskStore.setState((s) => {
    if (!s.threadIds[threadId]) return s;
    const { [threadId]: _cleared, ...threadIds } = s.threadIds;
    return { threadIds };
  });
}

/** 在选区所在对话的旁边新开一个对话，把对话引用带进它的输入框。 */
export function askInSidePane(excerpt: CapturedExcerpt, placement?: SidePanePlacement): boolean {
  return openSidePane({ kind: "excerpt", excerpt }, placement);
}

/** 同上，但带入的是文件引用块或文字（如文件预览里选中的段落）。 */
export function askContentInSidePane(
  content: ComposerContent,
  placement?: SidePanePlacement,
): boolean {
  return isComposerContentEmpty(content)
    ? false
    : openSidePane({ kind: "content", content }, placement);
}

type ChatSnapshot = ReturnType<typeof useChatStore.getState>;

function baseGroupIndex(chat: ChatSnapshot, threadId: string | null): number {
  const byThread = threadId
    ? chat.chatGroups.findIndex((group) => chatGroupActiveId(chat, group.id) === threadId)
    : -1;
  if (byThread >= 0) return byThread;
  return Math.max(
    0,
    chat.chatGroups.findIndex((group) => group.id === chat.focusedChatGroupId),
  );
}

/** 新对话沿用来源对话的工作区，与 splitChatGroup 的取法一致。 */
function workspaceOf(chat: ChatSnapshot, threadId: string | null): string | null {
  if (!threadId) return chat.draftWorkspaceUuid ?? null;
  return (
    chat.threads.find((thread) => thread.id === threadId)?.workspaceUuid ??
    chat.subagentTabs?.[threadId]?.workspaceUuid ??
    chat.draftWorkspaceUuid ??
    null
  );
}

/** 在指定分屏里新开一条对话标签。 */
function openTabInGroup(chat: ChatSnapshot, groupId: string, workspace: string | null): boolean {
  chat.focusChatGroup(groupId);
  useChatStore.getState().createThread(workspace);
  return true;
}

function placeNewThread(placement: SidePanePlacement): boolean {
  const chat = useChatStore.getState();
  const sourceId = placement.threadId ?? chat.activeThreadId;
  const groups = chat.chatGroups;
  const index = baseGroupIndex(chat, placement.threadId ?? null);
  const base = groups[index];
  if (placement.mode === "into" && base) {
    return openTabInGroup(chat, base.id, workspaceOf(chat, sourceId));
  }
  if (groups.length >= CHAT_GROUPS_MAX) {
    const neighbor = groups[index + 1] ?? groups[index - 1] ?? base;
    return neighbor ? openTabInGroup(chat, neighbor.id, workspaceOf(chat, sourceId)) : false;
  }
  if (base) chat.focusChatGroup(base.id);
  return Boolean(useChatStore.getState().splitChatGroup());
}

function openSidePane(seed: SideAskSeed, placement: SidePanePlacement = {}): boolean {
  if (!placeNewThread(placement)) return false;
  const threadId = useChatStore.getState().activeThreadId;
  if (!threadId) return false;
  useSideAskStore.setState((s) => ({
    threadIds: { ...s.threadIds, [threadId]: true },
    pending: { ...s.pending, [threadId]: seed },
  }));
  return true;
}

function takePending(threadId: string): SideAskSeed | null {
  const seed = useSideAskStore.getState().pending[threadId];
  if (!seed) return null;
  useSideAskStore.setState((s) => {
    const { [threadId]: _taken, ...pending } = s.pending;
    return { pending };
  });
  return seed;
}

/** 新对话输入框挂载后写入引用 chip 或引用文字，光标停在它后面。 */
export function useSideAskSeed(
  threadId: string | null,
  editableRef: RefObject<HTMLDivElement | null>,
  syncFromDom: () => void,
) {
  const hasPending = useSideAskStore((s) => Boolean(threadId && s.pending[threadId]));
  useEffect(() => {
    const el = editableRef.current;
    if (!threadId || !hasPending || !el) return;
    const seed = takePending(threadId);
    if (!seed) return;
    // 纯文字后换行再打字；引用块后 composerNodes 已补了空格。
    const plain = seed.kind === "content" && typeof seed.content === "string";
    const caret = document.createTextNode(plain ? "\n" : seed.kind === "excerpt" ? " " : "");
    if (seed.kind === "excerpt") el.append(createExcerptChip(seed.excerpt.ref), caret);
    else el.append(...composerNodes(seed.content), caret);
    syncFromDom();
    el.focus();
    const range = document.createRange();
    range.setStart(caret, caret.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [editableRef, hasPending, syncFromDom, threadId]);
}

export function resetSideAskForTests(): void {
  useSideAskStore.setState({ threadIds: {}, pending: {} });
}
