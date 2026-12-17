// monacoEnv 必须在任何 monaco API 使用前 import（装配离线 worker）。
import "../../../platform/monacoEnv";
import * as monaco from "monaco-editor";
import {
  MONACO_FONT_FAMILY,
  MONACO_FONT_SIZE,
  MONACO_SCROLLBAR_SIZE,
} from "../../../components/editor/constants";
import {
  PANE_SCROLLBAR_SIZE_PX,
  PANE_SCROLLBAR_THUMB_PX,
} from "../../../shared/ui/paneScrollbarMetrics";
import type { DiffHunk } from "../../../components/editor/gitHunks";
import {
  createHunkActionWidget,
  type HunkActionCallbacks,
} from "../../../components/editor/hunkActionWidget";
import { currentWorkspaceTheme } from "../../../components/editor/monacoWorkspaceTheme";
import { DIFF_LAYOUT, type DiffLayout } from "./constants";

/** 并排 / 单栏对应的 Monaco 选项；宽度退回由 `effectiveDiffLayout` 决定，不用 Monaco 自带的断点。 */
export function layoutOptions(layout: DiffLayout): monaco.editor.IDiffEditorOptions {
  return {
    renderSideBySide: layout === DIFF_LAYOUT.SIDE_BY_SIDE,
    useInlineViewWhenSpaceIsLimited: false,
  };
}

/** 创建编辑器栏里的对比编辑器：左侧基准只读，右侧是文件标签本身的 model。 */
export function createSideBySideDiffEditor(
  host: HTMLElement,
  layout: DiffLayout,
  readOnly: boolean,
): monaco.editor.IStandaloneDiffEditor {
  return monaco.editor.createDiffEditor(host, {
    ...layoutOptions(layout),
    theme: currentWorkspaceTheme(),
    automaticLayout: true,
    originalEditable: false,
    readOnly,
    minimap: { enabled: false },
    fontSize: MONACO_FONT_SIZE,
    fontFamily: MONACO_FONT_FAMILY,
    scrollBeyondLastLine: false,
    glyphMargin: false,
    // Monaco 自带的「还原此改动」箭头和行号菜单会绕开 `hunkActions` 直接改 model，
    // 保留 / 撤销只走我们的悬浮操作条。
    renderMarginRevertIcon: false,
    renderGutterMenu: false,
    renderOverviewRuler: true,
    scrollbar: {
      // 与主编辑器同一组；悬停变粗由 index.css 的 .sd-pane-monaco 规则覆盖（宿主见 SideBySideDiffView）。
      verticalScrollbarSize: MONACO_SCROLLBAR_SIZE,
      verticalSliderSize: PANE_SCROLLBAR_THUMB_PX,
      horizontalScrollbarSize: PANE_SCROLLBAR_SIZE_PX,
      horizontalSliderSize: PANE_SCROLLBAR_THUMB_PX,
    },
  });
}

/** 改后侧编辑器上的悬浮「保留 / 撤销」操作条集合。 */
export interface HunkWidgets {
  set(hunks: DiffHunk[]): void;
  clear(): void;
}

export function attachHunkWidgets(
  editor: monaco.editor.ICodeEditor,
  callbacks: HunkActionCallbacks,
): HunkWidgets {
  let widgets: monaco.editor.IContentWidget[] = [];
  const clear = () => {
    for (const widget of widgets) editor.removeContentWidget(widget);
    widgets = [];
  };
  return {
    set(hunks) {
      clear();
      for (const hunk of hunks) {
        const widget = createHunkActionWidget(hunk, callbacks);
        editor.addContentWidget(widget);
        widgets.push(widget);
      }
    },
    clear,
  };
}
