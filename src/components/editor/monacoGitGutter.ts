// 仅被懒加载的 MonacoEditor 引用，故不会把 monaco 拉进主包。
import * as monaco from "monaco-editor";
import {
  GIT_GUTTER_CLASS,
  GIT_DIFF_LINE_CLASS,
  GIT_HUNK_CLASS,
  GIT_DELETED_PREVIEW_MAX_LINES,
  deletedMoreLabel,
} from "./constants";
import { computeGutterMarks, type GutterMarks } from "./gitDiff";
import { computeHunks, hunkBaselineLines, type DiffHunk } from "./gitHunks";
import { createHunkActionWidget, type HunkActionCallbacks } from "./hunkActionWidget";
import { HEAD_GUTTER_CLASS } from "../../features/editor/pending-edits/constants";

/** 悬浮 hunk 操作回调（业务副作用由上层 `hunkActions` 落实，本层只触发）。 */
export type GitGutterCallbacks = HunkActionCallbacks;

/** 单次刷新的呈现选项。 */
export interface GitGutterUpdateOptions {
  /**
   * 是否渲染「红色旧行 view zone」与「悬浮确认/取消按钮」。仅当文件已保存（内容与
   * 磁盘/HEAD 对照口径一致）时为 true；编辑中（dirty）只保留行号槽底色，避免边输入
   * 边抖动视图、以及对未落盘内容做 hunk 提交导致口径错位。
   */
  showHunks: boolean;
  /**
   * 是否给改动行铺整行红绿底色。本对话改动要逐块审阅，铺底色；git HEAD 基线只是
   * 「相对上次提交」的提示（未跟踪文件会整页都算新增），只画行号槽色条，同 VS Code。
   */
  lineBackground: boolean;
  /**
   * 基线只是 git HEAD、不在任何对话的待审列表里：色条换成中性灰，和待审的绿 / 红区分开。
   */
  neutralGutter?: boolean;
}

/** 行号槽 git diff 控制器：随基线 / 内容变化重算并应用装饰、红行块与悬浮按钮。 */
export interface GitGutter {
  /** 用基线与当前内容重算并刷新；`baseline` 为 null（无 HEAD 基线）则清空。 */
  update(baseline: string | null, current: string, options?: GitGutterUpdateOptions): void;
  /** 清空所有装饰、view zone 与悬浮按钮。 */
  clear(): void;
  /** 释放并清空（编辑器销毁前调用）。 */
  dispose(): void;
}

/** 在编辑器上挂载行号槽 git diff 装饰 + 删除行预览 + 悬浮 hunk 操作。 */
export function attachGitGutter(
  editor: monaco.editor.IStandaloneCodeEditor,
  callbacks: GitGutterCallbacks,
): GitGutter {
  const collection = editor.createDecorationsCollection();
  let zoneIds: string[] = [];
  let widgets: monaco.editor.IContentWidget[] = [];

  function applyDecorations(
    marks: GutterMarks,
    lineBackground: boolean,
    neutralGutter: boolean,
  ): void {
    const gutter = neutralGutter ? HEAD_GUTTER_CLASS : GIT_GUTTER_CLASS;
    const model = editor.getModel();
    const lineCount = model?.getLineCount() ?? 0;
    const decorations: monaco.editor.IModelDeltaDecoration[] = [];
    const push = (line: number, gutterClass: string, lineClass: string) => {
      if (line < 1 || line > lineCount) return;
      decorations.push({
        range: new monaco.Range(line, 1, line, 1),
        options: {
          isWholeLine: true,
          linesDecorationsClassName: gutterClass,
          className: lineBackground ? lineClass : undefined,
        },
      });
    };
    for (const line of marks.added) push(line, gutter.ADDED, GIT_DIFF_LINE_CLASS.ADDED);
    for (const line of marks.modified) push(line, gutter.MODIFIED, GIT_DIFF_LINE_CLASS.MODIFIED);
    for (const line of marks.deleted) push(line, gutter.DELETED, GIT_DIFF_LINE_CLASS.DELETED);
    collection.set(decorations);
  }

  /** 按编辑器字体构建一段「红色旧行」预览 DOM，行对齐编辑器文本。 */
  function buildDeletedZone(lines: string[]): HTMLElement {
    const fontInfo = editor.getOption(monaco.editor.EditorOption.fontInfo);
    const node = document.createElement("div");
    node.className = GIT_HUNK_CLASS.DELETED_ZONE;
    node.style.fontFamily = fontInfo.fontFamily;
    node.style.fontSize = `${fontInfo.fontSize}px`;
    node.style.lineHeight = `${fontInfo.lineHeight}px`;
    const shown = lines.slice(0, GIT_DELETED_PREVIEW_MAX_LINES);
    for (const line of shown) {
      const el = document.createElement("div");
      el.className = GIT_HUNK_CLASS.DELETED_ZONE_LINE;
      // 空行用不换行空格占位，保证行高与计数一致。
      el.textContent = line.length > 0 ? line : "\u00A0";
      node.appendChild(el);
    }
    const remaining = lines.length - shown.length;
    if (remaining > 0) {
      const more = document.createElement("div");
      more.className = GIT_HUNK_CLASS.DELETED_ZONE_MORE;
      more.textContent = deletedMoreLabel(remaining);
      node.appendChild(more);
    }
    return node;
  }

  /** 该 hunk 红行预览占用的编辑器行数（含折叠提示行）。 */
  function deletedZoneHeight(baseCount: number): number {
    const shown = Math.min(baseCount, GIT_DELETED_PREVIEW_MAX_LINES);
    return shown + (baseCount > GIT_DELETED_PREVIEW_MAX_LINES ? 1 : 0);
  }

  /** 清掉上一轮的 view zone 与悬浮按钮（重算前调用）。 */
  function clearHunkVisuals(): void {
    if (zoneIds.length > 0) {
      editor.changeViewZones((accessor) => {
        for (const id of zoneIds) accessor.removeZone(id);
      });
      zoneIds = [];
    }
    if (widgets.length > 0) {
      for (const w of widgets) editor.removeContentWidget(w);
      widgets = [];
    }
  }

  /** 为每个 hunk 渲染红行预览（有删除时）与悬浮确认/取消按钮。 */
  function renderHunks(baseline: string, hunks: DiffHunk[]): void {
    editor.changeViewZones((accessor) => {
      for (const hunk of hunks) {
        if (hunk.baseCount <= 0) continue;
        const domNode = buildDeletedZone(hunkBaselineLines(baseline, hunk));
        zoneIds.push(
          accessor.addZone({
            // 当前侧 0-based curStart 之上插入红行块：curCount>0 时正好压在绿行上方；
            // 纯删除时压在删除点上方。afterLineNumber 0 = 文件最顶。
            afterLineNumber: hunk.curStart,
            heightInLines: deletedZoneHeight(hunk.baseCount),
            domNode,
          }),
        );
      }
    });
    for (const hunk of hunks) {
      const widget = createHunkActionWidget(hunk, callbacks);
      editor.addContentWidget(widget);
      widgets.push(widget);
    }
  }

  return {
    update(baseline, current, options) {
      clearHunkVisuals();
      if (baseline === null) {
        collection.clear();
        return;
      }
      applyDecorations(
        computeGutterMarks(baseline, current),
        options?.lineBackground ?? false,
        options?.neutralGutter ?? false,
      );
      if (options?.showHunks) {
        const hunks = computeHunks(baseline, current);
        if (hunks.length > 0) renderHunks(baseline, hunks);
      }
    },
    clear() {
      clearHunkVisuals();
      collection.clear();
    },
    dispose() {
      clearHunkVisuals();
      collection.clear();
    },
  };
}
