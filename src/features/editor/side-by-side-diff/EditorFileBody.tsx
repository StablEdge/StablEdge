import type { ComponentProps } from "react";
import { EditorBody } from "../../../components/editor/EditorBody";
import { FILE_VIEW_MODE, type FileViewMode } from "../../../stores/filePreviewModeStore";
import { PreviewSplitPanel } from "../preview-split/PreviewSplitPanel";
import { canShowPreviewSplit } from "../preview-split/previewSplitLayout";
import { canShowFileDiff, useDiffViewEntry } from "./diffViewStore";
import { SideBySideDiffPanel } from "./SideBySideDiffPanel";

type EditorFileBodyProps = ComponentProps<typeof EditorBody> & {
  /** 文件的视图模式；为并排时渲染「源码 | 预览」两栏。缺省按 `preview` 走单栏。 */
  viewMode?: FileViewMode;
};

/**
 * 文件标签主体，优先级：对比视图 > 源码与预览并排 > 普通 `EditorBody`（编辑器 / 预览 / 图片等）。
 * 关掉对比后回到之前的并排。编辑器分屏与对话临时预览窗共用。
 */
export function EditorFileBody({ viewMode, ...props }: EditorFileBodyProps) {
  const entry = useDiffViewEntry(props.tab.path);
  // 插件编辑器标签宿主不持有正文，并排 diff 无从比较。
  if (entry && !props.tab.pluginEditor && canShowFileDiff(props.tab)) {
    return (
      <SideBySideDiffPanel
        tab={props.tab}
        threadId={props.threadId}
        onChange={props.onChange}
        onSave={props.onSave}
      />
    );
  }
  if (viewMode === FILE_VIEW_MODE.SPLIT && canShowPreviewSplit(props.tab)) {
    return (
      <PreviewSplitPanel
        tab={props.tab}
        threadId={props.threadId}
        onChange={props.onChange}
        onSave={props.onSave}
        onSelectionCharsChange={props.onSelectionCharsChange}
      />
    );
  }
  return <EditorBody {...props} />;
}
