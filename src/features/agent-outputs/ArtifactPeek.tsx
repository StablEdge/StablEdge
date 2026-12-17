import { useMemo, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { X } from "../../shared/ui/icons";
import type { AgentOutputRow } from "../../generated/commands";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { ArtifactFileIcon } from "./ArtifactFileIcon";
import { artifactDisplayTitle, formatArtifactTime, toArtifactItem } from "./artifactRows";
import {
  ARTIFACT_ENTRY_OFFSET_PX,
  ARTIFACT_PEEK_DISMISS_CLASS,
  ARTIFACT_PEEK_FILE_ICON_SIZE,
  ARTIFACT_PEEK_ROW_CLASS,
  ARTIFACT_ROW_ACTION_ICON_SIZE,
  ARTIFACT_ROW_TIME_CLASS,
} from "./drawerConstants";
import { PeekFrame } from "./PeekFrame";
import { useArtifactRowControls } from "./useArtifactRowControls";

const markSeen = (ids: readonly string[]) => useArtifactOutputStore.getState().markSeen(ids);

function PeekRow({ row }: { row: AgentOutputRow }) {
  const { t } = useTranslation("artifacts");
  const item = useMemo(() => toArtifactItem(row), [row]);
  const title = artifactDisplayTitle(row);
  const seen = () => markSeen([row.id]);
  const { actions, onPointerDown, onContextMenu, consumeDrag, menu } = useArtifactRowControls(
    item,
    title,
    seen,
  );
  const open = () => {
    actions.openDefault();
    seen();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.key !== "Enter") return;
    event.preventDefault();
    open();
  };

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        data-artifact-peek-row={row.id}
        aria-label={title}
        className={ARTIFACT_PEEK_ROW_CLASS}
        onClick={() => {
          if (!consumeDrag()) open();
        }}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onContextMenu={onContextMenu}
      >
        <ArtifactFileIcon fileName={row.file_name} size={ARTIFACT_PEEK_FILE_ICON_SIZE} />
        <span className="min-w-0 flex-1 truncate text-body text-fg">{title}</span>
        <span className={ARTIFACT_ROW_TIME_CLASS}>{formatArtifactTime(row.created_at)}</span>
        <button
          type="button"
          className={ARTIFACT_PEEK_DISMISS_CLASS}
          title={t("peek.dismissOne")}
          aria-label={t("peek.dismissOne")}
          onClick={(event) => {
            event.stopPropagation();
            seen();
          }}
        >
          <X size={ARTIFACT_ROW_ACTION_ICON_SIZE} />
        </button>
      </div>
      {menu}
    </>
  );
}

export interface ArtifactPeekProps {
  /** 本对话还没处理的产物，新到在前；为空或不该显示时小窗淡出。 */
  rows: AgentOutputRow[];
  visible: boolean;
  /** 上边距：默认贴入口顶，遇到吸顶气泡时由抽屉算出下移后的值。 */
  top?: number;
  /** 一级入口栏的宽度（产物，或待确定 + 产物）；小窗贴在入口栏与编辑器开关左侧。 */
  entryBarWidth: number;
  /** 展开大窗口并切到「本对话」；由抽屉带上自己的归属，只在这一栏展开。 */
  onExpand: () => void;
}

/**
 * 大窗口收起时贴在入口左侧的小窗，列出本对话的新产物。高度随条数变化，最多直接显示
 * `ARTIFACT_PEEK_MAX_ROWS` 条、超出滚动。点一行打开并移除，× 只移除，✕ 全部记为已看过，
 * ⤢ 展开大窗口并切到「本对话」（保留呼吸灯，逐条悬停后才熄灭）。
 */
export function ArtifactPeek({
  rows,
  visible,
  top = ARTIFACT_ENTRY_OFFSET_PX,
  entryBarWidth,
  onExpand,
}: ArtifactPeekProps) {
  const { t } = useTranslation("artifacts");
  // 淡出期间保留最后一批行，不让小窗在动画里先塌成空壳。
  const lastRowsRef = useRef(rows);
  if (visible) lastRowsRef.current = rows;
  const shown = visible ? rows : lastRowsRef.current;

  return (
    <PeekFrame
      testId="artifact-peek"
      visible={visible}
      top={top}
      entryBarWidth={entryBarWidth}
      count={shown.length}
      labels={{
        title: t("peek.title"),
        expand: t("peek.expand"),
        dismissAll: t("peek.dismissAll"),
      }}
      onExpand={onExpand}
      onDismissAll={() => markSeen(shown.map((row) => row.id))}
    >
      {shown.map((row) => (
        <PeekRow key={row.id} row={row} />
      ))}
    </PeekFrame>
  );
}
