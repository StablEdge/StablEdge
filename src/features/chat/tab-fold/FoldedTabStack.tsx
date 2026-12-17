import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../../stores/chatStore";
import { DEFAULT_CHAT_MODE } from "../../../stores/chatState";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import { resolveTabModeIcon, threadHasToolUse } from "../../../components/Chat/tabModeIcon";
import { NetworkIcon } from "../master-slave/NetworkIcon";
import { isMaster } from "../master-slave/threadLinkModel";
import { useThreadLinkStore } from "../master-slave/threadLinkStore";
import { restoreFolded } from "./tabFoldActions";
import { useTabFoldStore } from "./tabFoldStore";
import { UnreadBadge } from "../../../shared/ui/UnreadBadge";
import {
  UNREAD_BADGE_RING_CLASS,
  UNREAD_BADGE_TONE,
} from "../../../shared/ui/unreadBadgeConstants";

/** 张数角标挂在最前面那张的右上角外，留缝取标签栏底色。 */
const STACK_BADGE_CLASS = `absolute -right-2 -top-1 z-10 ${UNREAD_BADGE_RING_CLASS} ring-surface`;

/** 收起再多，视觉上最多叠这么多层；具体个数看角标。 */
export const MAX_STACK_LAYERS = 5;
const CARD_WIDTH_PX = 112;
/** 每往后一层向右错开、上下各收进的像素。 */
const LAYER_OFFSET_PX = 4;
const LAYER_INSET_PX = 1;
const ICON_SIZE = 13;

function layerStyle(depth: number, layers: number): CSSProperties {
  return {
    left: depth * LAYER_OFFSET_PX,
    top: depth * LAYER_INSET_PX,
    bottom: depth * LAYER_INSET_PX,
    width: CARD_WIDTH_PX,
    zIndex: layers - depth,
  };
}

/**
 * 收起的对话在标签栏里叠成一摞：最前面一张是最近收起的那条，后面最多再叠四层，
 * 末尾蓝色角标写总数。点一下全部展开回标签栏，当前对话不变。没有收起的对话时不显示。
 */
export function FoldedTabStack({ groupId }: { groupId: string }) {
  const { t } = useTranslation("chat");
  const foldedIds = useTabFoldStore((s) => s.foldedIds);
  const threads = useChatStore((s) => s.threads);
  const modeByThread = useChatStore((s) => s.modeByThread);
  const linkGroups = useThreadLinkStore((s) => s.groups);
  const frontId = [...foldedIds].reverse().find((id) => threads.some((item) => item.id === id));
  const frontHasToolUse = useChatStore((s) => !frontId || threadHasToolUse(s, frontId));

  // 最近收起的在最前。
  const folded = [...foldedIds].reverse().flatMap((id) => {
    const thread = threads.find((item) => item.id === id);
    return thread ? [thread] : [];
  });
  if (folded.length === 0) return null;

  const count = folded.length;
  const layers = Math.min(count, MAX_STACK_LAYERS);
  const front = folded[0];
  // 与标签栏胶囊同源（arrangeCapsuleTabs 也按主从关系里有没有从对话认主对话）。
  const FrontIcon = isMaster(linkGroups, front.id)
    ? NetworkIcon
    : resolveTabModeIcon(modeByThread[front.id] ?? DEFAULT_CHAT_MODE, frontHasToolUse);
  const label = t("tabFold.stack", { count });
  const titles = folded.map((thread) => resolveThreadDisplayTitle(thread.title)).join("\n");

  return (
    <button
      type="button"
      // 按收起先后放回，标签顺序与收起前一致。
      onClick={() => restoreFolded(groupId, folded.map((thread) => thread.id).reverse())}
      className="group/stack relative mr-2 flex h-8 shrink-0 items-center"
      style={{ width: CARD_WIDTH_PX + (layers - 1) * LAYER_OFFSET_PX }}
      title={`${label}\n${titles}`}
      aria-label={label}
      data-testid="folded-tab-stack"
      data-layers={layers}
    >
      {Array.from({ length: layers }, (_, depth) => depth)
        .reverse()
        .map((depth) => (
          <span
            key={depth}
            aria-hidden="true"
            data-testid="folded-tab-stack-layer"
            className={`absolute flex items-center gap-1.5 overflow-hidden rounded-lg border border-line px-2.5 text-fg-muted transition-colors ${
              depth === 0
                ? "bg-surface-elevated group-hover/stack:bg-surface-hover group-hover/stack:text-fg-secondary"
                : "bg-surface-elevated shadow-sm"
            }`}
            style={layerStyle(depth, layers)}
          >
            {depth === 0 ? (
              <>
                <FrontIcon size={ICON_SIZE} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate text-left text-body">
                  {resolveThreadDisplayTitle(front.title)}
                </span>
              </>
            ) : null}
          </span>
        ))}
      {/* 只是个数，不催人：灰色角标（设计稿 11-12 ⑳）。 */}
      <UnreadBadge
        count={count}
        tone={UNREAD_BADGE_TONE.NEUTRAL}
        className={STACK_BADGE_CLASS}
        testId="folded-tab-stack-badge"
      />
    </button>
  );
}
