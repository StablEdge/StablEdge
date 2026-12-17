/**
 * 停靠条里的「后台整理上下文」胶囊：后台压缩任务在途时出现，换入或丢弃后消失。
 * 整理期间照常可以发消息（非阻断式上下文压缩设计 §5.4）。
 *
 * 流结束后任务可能移交轮后送达（设计 §5.2），所以只看暂存：认领、丢弃或后台轮询确认任务已不在时
 * 暂存被清掉，这个胶囊随之消失。
 *
 * 右侧「取消」见 `cancelBackgroundCompaction`。
 */
import { Loader2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { DOCK_BUTTON } from "../chat/composerDock";
import { DOCK_CHIP_ICON_SIZE } from "../chat/dock-chips/constants";
import { DockChip } from "../chat/dock-chips/DockChip";
import { useBackgroundCompactStore } from "./backgroundCompactStore";
import { cancelBackgroundCompaction } from "./cancelBackgroundCompaction";

export interface BackgroundCompactRowProps {
  threadId?: string | null;
}

export function BackgroundCompactRow({ threadId }: BackgroundCompactRowProps) {
  const { t } = useTranslation("chat");
  const pending = useBackgroundCompactStore((s) => (threadId ? s.byThread[threadId] : undefined));
  if (!pending || !threadId) return null;
  const hint = t("compact.backgroundHint");
  return (
    <DockChip
      kind="compact"
      testId="background-compact-row"
      live
      running
      icon={<Loader2 size={DOCK_CHIP_ICON_SIZE} className="animate-spin" />}
      segments={[
        { id: "title", content: t("dock.chip.compact") },
        { id: "hint", content: hint, secondary: true },
      ]}
      quickActions={
        <button
          type="button"
          data-testid="background-compact-cancel"
          title={t("compact.backgroundCancelHint")}
          onClick={() => void cancelBackgroundCompaction(threadId, pending.compactionId)}
          className={DOCK_BUTTON.secondary}
        >
          {t("compact.backgroundCancel")}
        </button>
      }
      bubble={{ title: t("compact.backgroundRunning"), secondary: hint }}
    />
  );
}
