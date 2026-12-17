import { useState, type ComponentProps, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { EditorBody } from "../../../components/editor/EditorBody";
import { FILE_VIEW_MODE } from "../../../stores/filePreviewModeStore";
import { PaneSplitter } from "../../../shared/ui/PaneSplitter";
import { useElementWidth } from "../side-by-side-diff/useElementWidth";
import { PERCENT_SCALE, PREVIEW_SPLIT_TEST_ID } from "./constants";
import { clampPreviewSplitRatio, effectivePreviewSplit } from "./previewSplitLayout";
import { usePreviewSplitRatio } from "./usePreviewSplitRatio";

type PreviewSplitPanelProps = Omit<ComponentProps<typeof EditorBody>, "preview">;

/**
 * 文件标签内的「源码 | 预览」并排：左 Monaco、右预览（HTML / Markdown / CSV），两栏吃同一份
 * 编辑器缓冲区，未保存的修改右栏也实时可见。
 *
 * 容器窄于阈值时临时只留预览一栏并给出提示，不改写用户的选择。预览栏始终占同一个子节点位置，
 * 并排 ↔ 单栏切换时不重建（HTML 预览的 iframe、注释层都不受影响）。
 *
 * 比例拖动时只改本地状态，松手才写一次 UI 偏好。
 */
export function PreviewSplitPanel({
  tab,
  threadId,
  onChange,
  onSave,
  onSelectionCharsChange,
}: PreviewSplitPanelProps) {
  const { t } = useTranslation("editor");
  const [rootRef, width] = useElementWidth<HTMLDivElement>();
  const [prefRatio, setPrefRatio] = usePreviewSplitRatio();
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const split = effectivePreviewSplit(FILE_VIEW_MODE.SPLIT, width);
  const ratio = clampPreviewSplitRatio(dragRatio ?? prefRatio, width);

  const onResizeStart = (event: ReactPointerEvent) => {
    event.preventDefault();
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    let latest: number | null = null;
    const onMove = (ev: PointerEvent) => {
      latest = clampPreviewSplitRatio((ev.clientX - rect.left) / rect.width, rect.width);
      setDragRatio(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      // 偏好写入与本地预览清除在同一事件里合批，不会先弹回旧比例；没拖动过就不写。
      if (latest !== null) setPrefRatio(latest);
      setDragRatio(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div
      ref={rootRef}
      data-testid={PREVIEW_SPLIT_TEST_ID.ROOT}
      data-split={String(split)}
      className="flex h-full min-h-0 w-full min-w-0 flex-row"
    >
      {split && (
        <div
          data-testid={PREVIEW_SPLIT_TEST_ID.CODE_PANE}
          className="min-h-0 min-w-0"
          style={{ flex: `0 0 ${ratio * PERCENT_SCALE}%` }}
        >
          <EditorBody
            tab={tab}
            preview={false}
            threadId={threadId}
            onChange={onChange}
            onSave={onSave}
            onSelectionCharsChange={onSelectionCharsChange}
          />
        </div>
      )}
      {split && <PaneSplitter orientation="vertical" onResizeStart={onResizeStart} />}
      <div
        data-testid={PREVIEW_SPLIT_TEST_ID.PREVIEW_PANE}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {!split && (
          <div
            data-testid={PREVIEW_SPLIT_TEST_ID.NARROW_HINT}
            className="shrink-0 truncate border-b border-line px-2 py-0.5 text-caption text-fg-subtle"
          >
            {t("file.splitNarrowHint")}
          </div>
        )}
        <div className="min-h-0 flex-1">
          <EditorBody
            tab={tab}
            preview
            threadId={threadId}
            onChange={onChange}
            onSave={onSave}
            onSelectionCharsChange={onSelectionCharsChange}
          />
        </div>
      </div>
    </div>
  );
}
