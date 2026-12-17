import * as monaco from "monaco-editor";
import { useEffect, useRef } from "react";
import { computeHunks } from "../../../components/editor/gitHunks";
import type { HunkActionCallbacks } from "../../../components/editor/hunkActionWidget";
import { languageForPath } from "../../../components/editor/languageMap";
import { acquireModel } from "../../../components/editor/monacoModelCache";
import {
  ensureWorkspaceThemes,
  watchWorkspaceTheme,
} from "../../../components/editor/monacoWorkspaceTheme";
import { disposeModelsLater } from "../../../components/editor/deferredModelDispose";
import { safeDispose, safeDisposeAll } from "../../../components/editor/safeDispose";
import { PANE_MONACO_CLASS } from "../../../shared/ui/paneScrollbarMetrics";
import { DENSITY_FIXED_CLASS } from "../../../shared/theme/constants";
// 直接引叶子模块：本组件是 lazy 块，走 workspace-search 桶文件会拖进整条依赖图。
import { registerActiveMonacoEditor } from "../../workspace-search/monacoFind";
import type { DiffLayout } from "./constants";
import {
  attachHunkWidgets,
  createSideBySideDiffEditor,
  layoutOptions,
  type HunkWidgets,
} from "./sideBySideDiffEditor";
import "./sideBySideDiff.css";

export interface SideBySideDiffViewProps {
  path: string;
  /** 右侧（当前）内容，即文件标签的编辑缓冲区。 */
  value: string;
  /** 左侧基准内容。 */
  original: string;
  /** 实际渲染的布局（已按宽度退回过）。 */
  layout: DiffLayout;
  readOnly: boolean;
  /** 是否显示按 hunk 的「保留 / 撤销」：本对话基准且已保存时才为 true。 */
  showHunks: boolean;
  hunkCallbacks: HunkActionCallbacks;
  onChange: (value: string) => void;
  onSave: () => void;
}

/**
 * 编辑器栏里的对比编辑器（Monaco DiffEditor）。右侧直接挂文件标签的缓存 model，
 * 在这里改动与普通编辑器同一份缓冲区（撤销栈、脏标记、保存都一致）；左侧基准只读。
 *
 * 按 hunk 的操作条挂在右侧编辑器上，hunk 由 `computeHunks` 计算（与单栏行号槽同一
 * 口径），点击后经 `hunkCallbacks` 落到 `hunkActions`。
 */
export function SideBySideDiffView(props: SideBySideDiffViewProps) {
  const { path, value, original, layout, readOnly, showHunks } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const originalModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const widgetsRef = useRef<HunkWidgets | null>(null);
  const latest = useRef(props);
  latest.current = props;

  const refreshHunks = () => {
    const widgets = widgetsRef.current;
    const orig = originalModelRef.current;
    const diff = diffRef.current;
    if (!widgets || !orig || !diff) return;
    if (!latest.current.showHunks) {
      widgets.clear();
      return;
    }
    widgets.set(computeHunks(orig.getValue(), diff.getModifiedEditor().getValue()));
  };
  const refreshRef = useRef(refreshHunks);
  refreshRef.current = refreshHunks;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    ensureWorkspaceThemes();
    const init = latest.current;
    const diff = createSideBySideDiffEditor(host, init.layout, init.readOnly);
    const originalModel = monaco.editor.createModel(init.original, languageForPath(path));
    // 右侧与普通编辑器共用标签的缓存 model（归标签所有，这里不释放）。
    const modifiedModel = acquireModel(path, init.value);
    if (modifiedModel.getValue() !== init.value) modifiedModel.setValue(init.value);
    diff.setModel({ original: originalModel, modified: modifiedModel });
    diffRef.current = diff;
    originalModelRef.current = originalModel;

    const modifiedEditor = diff.getModifiedEditor();
    widgetsRef.current = attachHunkWidgets(modifiedEditor, {
      onConfirmHunk: (hunk) => latest.current.hunkCallbacks.onConfirmHunk(hunk),
      onRevertHunk: (hunk) => latest.current.hunkCallbacks.onRevertHunk(hunk),
    });
    const unregisterFind = registerActiveMonacoEditor(modifiedEditor);
    const diffSub = diff.onDidUpdateDiff(() => refreshRef.current());
    const contentSub = modifiedEditor.onDidChangeModelContent(() =>
      latest.current.onChange(modifiedEditor.getValue()),
    );
    modifiedEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () =>
      latest.current.onSave(),
    );
    const unwatchTheme = watchWorkspaceTheme();

    return () => {
      unwatchTheme();
      unregisterFind();
      widgetsRef.current?.clear();
      widgetsRef.current = null;
      safeDisposeAll([diffSub, contentSub]);
      diffRef.current = null;
      originalModelRef.current = null;
      safeDispose(diff);
      disposeModelsLater([originalModel]);
    };
  }, [path]);

  // 外部改写（撤销 hunk 写回、从磁盘重载）同步到右侧；diff 重算后会触发 refreshHunks。
  useEffect(() => {
    const model = diffRef.current?.getModifiedEditor().getModel();
    if (model && model.getValue() !== value) model.setValue(value);
  }, [value]);

  useEffect(() => {
    const model = originalModelRef.current;
    if (model && model.getValue() !== original) model.setValue(original);
  }, [original]);

  useEffect(() => {
    diffRef.current?.updateOptions(layoutOptions(layout));
  }, [layout]);

  useEffect(() => {
    diffRef.current?.updateOptions({ readOnly });
  }, [readOnly]);

  useEffect(() => {
    refreshRef.current();
  }, [showHunks]);

  return (
    <div ref={hostRef} className={`${PANE_MONACO_CLASS} ${DENSITY_FIXED_CLASS} h-full w-full`} />
  );
}
