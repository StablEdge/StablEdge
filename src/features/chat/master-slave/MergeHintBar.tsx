import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import type { TabMergeHover } from "../../../shared/ui/WorkspaceTabBar";
import {
  MERGE_HINT_BAD_CLASS,
  MERGE_HINT_CLASS,
  MERGE_HINT_OFFSET_PX,
  MERGE_HINT_OK_CLASS,
  THREAD_LINK_ERROR_I18N_GENERIC,
  THREAD_LINK_ERROR_I18N_PARAMS,
} from "./constants";

export interface MergeHintBarProps {
  hover: TabMergeHover | null;
  masterId: string | null;
}

/** 拖到标签中区停留后跟随指针的提示条：合法时说明结果，跨项目补一句左栏成组，不合法时给原因。 */
export function MergeHintBar({ hover, masterId }: MergeHintBarProps) {
  const { t } = useTranslation("chat");
  const threads = useChatStore((s) => s.threads);
  if (!hover || !masterId) return null;
  const master = threads.find((thread) => thread.id === masterId);
  const source = threads.find((thread) => thread.id === hover.sourceId);
  const title = resolveThreadDisplayTitle(master?.title ?? "") || t("masterSlave.untitled");
  const cross = (master?.workspaceUuid ?? null) !== (source?.workspaceUuid ?? null);
  const text = hover.verdict.ok
    ? t(cross ? "masterSlave.merge.hintCross" : "masterSlave.merge.hint", { master: title })
    : t(hover.verdict.reasonKey ?? THREAD_LINK_ERROR_I18N_GENERIC, THREAD_LINK_ERROR_I18N_PARAMS);
  return createPortal(
    <div
      role="status"
      data-testid="merge-hint-bar"
      data-ok={hover.verdict.ok || undefined}
      className={`${MERGE_HINT_CLASS} ${hover.verdict.ok ? MERGE_HINT_OK_CLASS : MERGE_HINT_BAD_CLASS}`}
      style={{ left: hover.x + MERGE_HINT_OFFSET_PX, top: hover.y + MERGE_HINT_OFFSET_PX }}
    >
      {text}
    </div>,
    document.body,
  );
}
