/**
 * 「关闭空闲对话」的判定：在「折叠空闲对话」的条件（不是当前标签、不在跑、没待答卡片、
 * 没后台活、没未读）之上，再排除屏幕上的、意外中断的、前置的、主从对话里的、有草稿的，
 * 以及 `IDLE_TAB_UNVIEWED_MS` 内看过的。只作用于本栏（用户 11-26 定）。
 */
import type { ChatState } from "../../../stores/chatState";
import { chatGroupTabs, visibleChatThreadIds } from "../../../stores/chatActions/chatGroupActions";
import { threadHasComposerDraft } from "../../../stores/chatActions/emptyThreadCloseAction";
import { isMaster, masterOf } from "../master-slave/threadLinkModel";
import { useThreadLinkStore } from "../master-slave/threadLinkStore";
import { foldBlockReason, type FoldBlockReason } from "../tab-fold/tabFoldRules";
import { readBackgroundSources } from "../tab-fold/tabFoldBackground";
import { IDLE_CLOSE_BLOCK_REASON, IDLE_TAB_UNVIEWED_MS } from "./constants";
import { lastVisibleAtOf } from "./tabViewClock";

export type IdleCloseBlockReason =
  | FoldBlockReason
  | (typeof IDLE_CLOSE_BLOCK_REASON)[keyof typeof IDLE_CLOSE_BLOCK_REASON];

/** 判定要用的事实，由调用方从各 store 收集。 */
export interface IdleTabFacts {
  foldBlock: FoldBlockReason | null;
  visible: boolean;
  interrupted: boolean;
  tabPinned: boolean;
  inCapsule: boolean;
  hasDraft: () => boolean;
  lastVisibleAt: number | undefined;
}

/** 不能关时给出原因；可以关返回 null。草稿最贵，放最后取。 */
export function idleCloseBlockReason(
  facts: IdleTabFacts,
  now: number,
  minUnviewedMs: number = IDLE_TAB_UNVIEWED_MS,
): IdleCloseBlockReason | null {
  if (facts.foldBlock) return facts.foldBlock;
  if (facts.visible) return IDLE_CLOSE_BLOCK_REASON.VISIBLE;
  if (facts.interrupted) return IDLE_CLOSE_BLOCK_REASON.INTERRUPTED;
  if (facts.tabPinned) return IDLE_CLOSE_BLOCK_REASON.PINNED;
  if (facts.inCapsule) return IDLE_CLOSE_BLOCK_REASON.CAPSULE;
  if (facts.lastVisibleAt !== undefined && now - facts.lastVisibleAt < minUnviewedMs) {
    return IDLE_CLOSE_BLOCK_REASON.RECENT;
  }
  if (facts.hasDraft()) return IDLE_CLOSE_BLOCK_REASON.DRAFT;
  return null;
}

/** 本栏里「关闭空闲对话」会关掉的标签。 */
export function idleClosableIds(state: ChatState, groupId: string, now = Date.now()): string[] {
  const sources = readBackgroundSources();
  const visible = new Set(visibleChatThreadIds(state));
  const pinned = new Set(state.pinnedTabIds ?? []);
  const interrupted = new Set(state.interruptedThreadIds ?? []);
  const links = useThreadLinkStore.getState().groups ?? {};
  return chatGroupTabs(state, groupId).filter(
    (id) =>
      idleCloseBlockReason(
        {
          foldBlock: foldBlockReason(state, groupId, id, sources),
          visible: visible.has(id),
          interrupted: interrupted.has(id),
          tabPinned: pinned.has(id),
          inCapsule: isMaster(links, id) || masterOf(links, id) !== null,
          hasDraft: () => threadHasComposerDraft(id),
          lastVisibleAt: lastVisibleAtOf(id),
        },
        now,
      ) === null,
  );
}
