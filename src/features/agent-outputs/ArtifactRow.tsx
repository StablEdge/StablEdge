import { memo, useMemo, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Download, ExternalLink, FolderOpen, MessageCircle } from "../../shared/ui/icons";
import type { AgentOutputRow } from "../../generated/commands";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { useChatStore } from "../../stores/chatStore";
import { ArtifactFileIcon } from "./ArtifactFileIcon";
import { artifactDisplayTitle, formatArtifactTime, toArtifactItem } from "./artifactRows";
import {
  ARTIFACT_ROW_ACTION_CLASS,
  ARTIFACT_ROW_ACTION_ICON_SIZE,
  ARTIFACT_ROW_ACTIONS_CLASS,
  ARTIFACT_ROW_CLASS,
  ARTIFACT_ROW_FILE_ICON_SIZE,
  ARTIFACT_ROW_SOURCE_CLASS,
  ARTIFACT_ROW_STAGGER_MAX,
  ARTIFACT_ROW_STAGGER_MS,
  ARTIFACT_ROW_TIME_CLASS,
  ARTIFACT_ROW_TITLE_CLASS,
  ARTIFACT_SOURCE_ICON_SIZE,
  ARTIFACT_UNSEEN_DOT_CLASS,
} from "./drawerConstants";
import { useArtifactRowControls } from "./useArtifactRowControls";

export interface ArtifactRowProps {
  row: AgentOutputRow;
  threadTitle: string;
  /** 由当前对话产出：常亮一层浅底，来源写「本对话」。 */
  here: boolean;
  unseen: boolean;
  /** 在分组里的序号，只用来错开入场动画。 */
  order: number;
}

/**
 * 大窗口里的一件产物：标题一行，「💬 对话名 · 时间」一行。点行在工作区打开，
 * 点对话名跳到那个对话；三个操作常驻但平时淡显。行数据是 store 里的稳定引用，
 * memo 让「加载更多」只渲染新到的行。
 */
export const ArtifactRow = memo(function ArtifactRow({
  row,
  threadTitle,
  here,
  unseen,
  order,
}: ArtifactRowProps) {
  const { t } = useTranslation("artifacts");
  const item = useMemo(() => toArtifactItem(row), [row]);
  const title = artifactDisplayTitle(row);
  const markSeen = () => useArtifactOutputStore.getState().markSeen([row.id]);
  const { actions, onPointerDown, onContextMenu, consumeDrag, menu } = useArtifactRowControls(
    item,
    title,
    markSeen,
  );
  const sourceLabel = here ? t("row.thisThread") : threadTitle;

  const open = () => {
    if (consumeDrag()) return;
    actions.openDefault();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.key !== "Enter") return;
    event.preventDefault();
    actions.openDefault();
  };

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        data-artifact-row={row.id}
        data-here={here ? "" : undefined}
        aria-label={title}
        className={ARTIFACT_ROW_CLASS}
        style={{
          animationDelay: `${Math.min(order, ARTIFACT_ROW_STAGGER_MAX) * ARTIFACT_ROW_STAGGER_MS}ms`,
        }}
        onClick={open}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerEnter={unseen ? markSeen : undefined}
        onContextMenu={onContextMenu}
      >
        {unseen ? (
          <span className={ARTIFACT_UNSEEN_DOT_CLASS} role="status" aria-label={t("row.unseen")} />
        ) : null}
        <span className="grid self-center">
          <ArtifactFileIcon fileName={row.file_name} size={ARTIFACT_ROW_FILE_ICON_SIZE} />
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block ${ARTIFACT_ROW_TITLE_CLASS}`}>{title}</span>
          <span className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              className={ARTIFACT_ROW_SOURCE_CLASS}
              title={here ? t("row.inThisThread") : t("row.jumpToThread", { name: threadTitle })}
              onClick={(event) => {
                event.stopPropagation();
                if (!here && row.thread_id) useChatStore.getState().switchThread(row.thread_id);
              }}
            >
              <MessageCircle size={ARTIFACT_SOURCE_ICON_SIZE} className="shrink-0" />
              <span className="truncate">{sourceLabel}</span>
            </button>
            <span className={ARTIFACT_ROW_TIME_CLASS}>· {formatArtifactTime(row.created_at)}</span>
          </span>
        </span>
        <span className={ARTIFACT_ROW_ACTIONS_CLASS}>
          {(
            [
              ["open", t("action.openFile"), ExternalLink, actions.open],
              ["reveal", t("action.revealFolder"), FolderOpen, actions.reveal],
              ["saveAs", t("action.saveAs"), Download, () => void actions.saveAs()],
            ] as const
          ).map(([id, label, Icon, run]) => (
            <button
              key={id}
              type="button"
              className={ARTIFACT_ROW_ACTION_CLASS}
              disabled={actions.busy}
              title={label}
              aria-label={label}
              onClick={(event) => {
                event.stopPropagation();
                run();
              }}
            >
              <Icon size={ARTIFACT_ROW_ACTION_ICON_SIZE} />
            </button>
          ))}
        </span>
      </div>
      {menu}
    </>
  );
});
