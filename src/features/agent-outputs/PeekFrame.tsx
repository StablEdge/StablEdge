import type { ReactNode } from "react";
import { Maximize2, X } from "../../shared/ui/icons";
import { artifactPeekListHeight } from "./artifactRows";
import {
  ARTIFACT_ENTRY_OFFSET_PX,
  ARTIFACT_ENTRY_SIBLINGS_PX,
  ARTIFACT_PANEL_ICON_BUTTON_CLASS,
  ARTIFACT_PEEK_CLASS,
  ARTIFACT_PEEK_COUNT_CLASS,
  ARTIFACT_PEEK_GAP_PX,
  ARTIFACT_PEEK_HEADER_CLASS,
  ARTIFACT_PEEK_LIST_CLASS,
  ARTIFACT_PEEK_WIDTH_PX,
  ARTIFACT_ROW_ACTION_ICON_SIZE,
} from "./drawerConstants";

export interface PeekFrameLabels {
  title: string;
  /** 整个小窗的无障碍名；缺省用标题。 */
  aria?: string;
  expand: string;
  dismissAll: string;
}

export interface PeekFrameProps {
  testId: string;
  visible: boolean;
  top: number;
  entryBarWidth: number;
  count: number;
  labels: PeekFrameLabels;
  onExpand: () => void;
  onDismissAll: () => void;
  children: ReactNode;
}

/**
 * 收起小窗的外壳：贴在入口栏与编辑器开关左侧，标题 + 数量 + ⤢ 展开 + ✕ 关闭，下面是行列表。
 * 「本对话新产物」与「待确定新问题」两个小窗共用，外观与交互一致。
 */
export function PeekFrame({
  testId,
  visible,
  top,
  entryBarWidth,
  count,
  labels,
  onExpand,
  onDismissAll,
  children,
}: PeekFrameProps) {
  return (
    <section
      className={`${ARTIFACT_PEEK_CLASS} ${visible ? "" : "is-hidden"}`}
      style={{
        top,
        right:
          ARTIFACT_ENTRY_OFFSET_PX +
          entryBarWidth +
          ARTIFACT_ENTRY_SIBLINGS_PX +
          ARTIFACT_PEEK_GAP_PX,
        width: ARTIFACT_PEEK_WIDTH_PX,
      }}
      data-testid={testId}
      aria-label={labels.aria ?? labels.title}
      aria-hidden={!visible}
      inert={!visible}
      data-window-control="true"
    >
      <header className={ARTIFACT_PEEK_HEADER_CLASS}>
        <h2 className="text-caption font-semibold text-fg">{labels.title}</h2>
        <span className={ARTIFACT_PEEK_COUNT_CLASS} data-testid={`${testId}-count`}>
          {count}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          className={ARTIFACT_PANEL_ICON_BUTTON_CLASS}
          title={labels.expand}
          aria-label={labels.expand}
          onClick={onExpand}
        >
          <Maximize2 size={ARTIFACT_ROW_ACTION_ICON_SIZE} />
        </button>
        <button
          type="button"
          className={ARTIFACT_PANEL_ICON_BUTTON_CLASS}
          title={labels.dismissAll}
          aria-label={labels.dismissAll}
          onClick={onDismissAll}
        >
          <X size={ARTIFACT_ROW_ACTION_ICON_SIZE} />
        </button>
      </header>
      <div className={ARTIFACT_PEEK_LIST_CLASS} style={{ height: artifactPeekListHeight(count) }}>
        {children}
      </div>
    </section>
  );
}
