// monacoEnv 必须在任何 monaco API 使用前 import（装配离线 worker，见该文件）。
import "../../platform/monacoEnv";
import * as monaco from "monaco-editor";
import { useEffect, useRef } from "react";
import {
  MONACO_FONT_SIZE,
  MONACO_FONT_FAMILY,
  MONACO_TAB_SIZE,
  MONACO_SCROLLBAR_SIZE,
  GIT_GUTTER_RECOMPUTE_DEBOUNCE_MS,
} from "./constants";
import {
  PANE_MONACO_CLASS,
  PANE_SCROLLBAR_SIZE_PX,
  PANE_SCROLLBAR_THUMB_PX,
} from "../../shared/ui/paneScrollbarMetrics";
import {
  currentWorkspaceTheme,
  ensureWorkspaceThemes,
  watchWorkspaceTheme,
} from "./monacoWorkspaceTheme";
import { configureMonacoDiagnostics } from "./monacoDiagnostics";
import { acquireModel, restoreViewState, saveViewState } from "./monacoModelCache";
import { attachCodeReferenceCopy, useMonacoReveal } from "./monacoCodeReference";
import { attachGitGutter, type GitGutter } from "./monacoGitGutter";
import { safeDispose, safeDisposeAll } from "./safeDispose";
import { confirmHunkEdit, revertHunkEdit } from "./hunkActions";
import { useEditorStore, type FileEditorTab } from "../../stores/editorStore";
import { useEditChangesStore } from "../../stores/editChangesStore";
import { DENSITY_FIXED_CLASS } from "../../shared/theme/constants";
import type { EditChange } from "../../generated/commands";
import {
  gutterUpdateOptions,
  useEditorDiffBaseline,
} from "../../features/editor/pending-edits/useEditorDiffBaseline";
import { PendingEditNotice } from "../../features/editor/pending-edits/PendingEditNotice";
// 直接引叶子模块：MonacoEditor 是 lazy 块，走 workspace-search 桶文件会把
// 调度器（对话搜索弹窗 / chatStore / 文件搜索）整条依赖图拖进来。
import { registerActiveMonacoEditor } from "../../features/workspace-search/monacoFind";
import { togglePreviewSplit } from "../../features/editor/preview-split/togglePreviewSplit";

interface MonacoEditorProps {
  path: string;
  value: string;
  readOnly: boolean;
  threadId: string | null;
  onChange: (value: string) => void;
  onSave: () => void;
  onSelectionCharsChange?: (count: number) => void;
}

/** 在「程序写入」标记下执行：期间的内容变化不回传 onChange。 */
function withProgrammaticWrite(flag: { current: boolean }, run: () => void): void {
  flag.current = true;
  try {
    run();
  } finally {
    flag.current = false;
  }
}

/**
 * 单文件 Monaco 编辑器薄封装。
 *
 * 编辑器实例只在挂载时创建一次；`path` 变化（同一分屏里切文件标签）只换 model 并
 * 存 / 取视图状态，model 由 `monacoModelCache` 按标签生命周期持有。明暗主题随根节点
 * `.dark` class 切换；Cmd/Ctrl+S 触发外部保存。受控更新时只在外部值与编辑器现值不一致
 * 时 setValue，避免打断输入。
 */
export function MonacoEditor({
  path,
  value,
  readOnly,
  threadId,
  onChange,
  onSave,
  onSelectionCharsChange,
}: MonacoEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const gutterRef = useRef<GitGutter | null>(null);
  // 对照基线（null = 无基线 → 不画行号槽）。有待审改动（本对话或本项目别的对话）时取该对话基线，否则取 git HEAD。
  const baselineRef = useRef<string | null>(null);
  // 基线来自待审改动时才铺整行底色、显示红行块与保留 / 撤销按钮；git HEAD 基线只画中性色条。
  const actionableRef = useRef(false);
  // 保留 / 撤销 / diff 都用改动归属的对话（可能不是当前对话），由下方基线 hook 每次渲染更新。
  const changeRef = useRef<EditChange | undefined>(undefined);
  const threadRef = useRef<string | null>(null);
  const gutterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 程序写入（setValue / 换 model）期间为 true：压住 onChange，避免 Monaco 统一换行后的
  // 内容被当成用户修改回传，把标签误标成未保存。
  const programmaticRef = useRef(false);
  // 是否已保存（与磁盘一致）：编辑中（dirty）不渲染红行块与悬浮按钮，避免抖动与口径错位。
  const dirty = useEditorStore(
    (s) =>
      s.tabs.find((t): t is FileEditorTab => t.kind === "file" && t.path === path)?.dirty ?? false,
  );
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const pathRef = useRef(path);
  pathRef.current = path;
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onSelectionCharsChangeRef = useRef(onSelectionCharsChange);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onSelectionCharsChangeRef.current = onSelectionCharsChange;

  // 用最新 baseline / dirty 刷新行号槽与红行块/悬浮按钮（被多处触发，集中一处口径一致）。
  const refreshGutter = () => {
    const editor = editorRef.current;
    if (!editor) return;
    gutterRef.current?.update(
      baselineRef.current,
      editor.getValue(),
      gutterUpdateOptions(actionableRef.current, dirtyRef.current),
    );
  };
  const refreshGutterRef = useRef(refreshGutter);
  refreshGutterRef.current = refreshGutter;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    configureMonacoDiagnostics();
    ensureWorkspaceThemes();
    // model 由下方按 path 的 effect 挂上，这里只建编辑器本身。
    const editor = monaco.editor.create(host, {
      model: null,
      theme: currentWorkspaceTheme(),
      readOnly,
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: MONACO_FONT_SIZE,
      fontFamily: MONACO_FONT_FAMILY,
      scrollBeyondLastLine: false,
      tabSize: MONACO_TAB_SIZE,
      renderWhitespace: "selection",
      glyphMargin: false,
      // 对齐 Cursor：滚动代码时在顶部保留当前函数 / 类 / 标签等父级作用域。
      stickyScroll: {
        enabled: true,
        maxLineCount: 5,
        defaultModel: "foldingProviderModel",
        scrollWithEditor: true,
      },
      // 始终渲染校验装饰（波浪线 + 标尺刻度），不因只读/失焦被吞。
      renderValidationDecorations: "on",
      overviewRulerLanes: 3,
      overviewRulerBorder: true,
      scrollbar: {
        // 悬停变粗到 --pane-scrollbar-thumb-hover 由 index.css 的 .sd-pane-monaco 规则覆盖。
        verticalScrollbarSize: MONACO_SCROLLBAR_SIZE,
        verticalSliderSize: PANE_SCROLLBAR_THUMB_PX,
        horizontalScrollbarSize: PANE_SCROLLBAR_SIZE_PX,
        horizontalSliderSize: PANE_SCROLLBAR_THUMB_PX,
      },
    });
    editorRef.current = editor;
    const unregisterFind = registerActiveMonacoEditor(editor);
    gutterRef.current = attachGitGutter(editor, {
      onConfirmHunk: (hunk) => {
        const baseline = baselineRef.current;
        const hunkPath = pathRef.current;
        const thread = threadRef.current;
        const target = changeRef.current;
        if (baseline === null || !actionableRef.current || !thread || !target) return;
        void confirmHunkEdit(thread, target, baseline, editor.getValue(), hunk).then(
          (nextBaseline) => {
            // 保存期间已切到别的文件：新基线属于旧文件，不能写进当前文件的口径。
            if (nextBaseline === null || pathRef.current !== hunkPath) return;
            baselineRef.current = nextBaseline;
            refreshGutterRef.current();
          },
        );
      },
      onRevertHunk: (hunk) => {
        const baseline = baselineRef.current;
        const thread = threadRef.current;
        if (baseline === null || !actionableRef.current || !thread) return;
        void revertHunkEdit(thread, pathRef.current, baseline, editor.getValue(), hunk);
      },
    });

    const sub = editor.onDidChangeModelContent(() => {
      if (!programmaticRef.current) onChangeRef.current(editor.getValue());
      // 行号槽随内容防抖重算（基线不变，仅对照当前内容）。
      if (gutterTimerRef.current) clearTimeout(gutterTimerRef.current);
      gutterTimerRef.current = setTimeout(() => {
        refreshGutterRef.current();
      }, GIT_GUTTER_RECOMPUTE_DEBOUNCE_MS);
    });
    const selectionSub = editor.onDidChangeCursorSelection((event) => {
      const model = editor.getModel();
      const selection = event.selection;
      const selected = model ? model.getValueInRange(selection).length : 0;
      onSelectionCharsChangeRef.current?.(selected);
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => onSaveRef.current());
    // Ctrl/⌘+K V：源码 ↔ 并排。只在编辑器有焦点时生效，不占用全局快捷键。
    editor.addCommand(
      monaco.KeyMod.chord(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, monaco.KeyCode.KeyV),
      () => void togglePreviewSplit(pathRef.current),
    );

    const unwatchTheme = watchWorkspaceTheme();

    return () => {
      // 卸载（切到主页 / 浏览器等非文本标签）时同样留住视图状态，切回来光标和滚动还在。
      // model 不在这里释放：它归标签所有，关标签时由 `monacoModelCache` 释放。
      saveViewState(pathRef.current, editor);
      unwatchTheme();
      safeDisposeAll([sub, selectionSub]);
      unregisterFind();
      if (gutterTimerRef.current) clearTimeout(gutterTimerRef.current);
      safeDispose(gutterRef.current);
      gutterRef.current = null;
      baselineRef.current = null;
      safeDispose(editor);
      editorRef.current = null;
      onSelectionCharsChangeRef.current?.(0);
    };
    // 编辑器只建一次；path / value / readOnly 的变化都走下方的 effect。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 切文件：存旧文件的视图状态 → 换上新文件的缓存 model → 恢复它的视图状态。
  // 必须声明在受控同步 / 基线 / 回跳这些 effect 之前，它们都假定编辑器上已是当前 model。
  useEffect(() => {
    const host = hostRef.current;
    const editor = editorRef.current;
    if (!host || !editor) return;
    const model = acquireModel(path, valueRef.current);
    // 标签不可见期间外部改写了内容（从磁盘重载 / agent 写入）：挂上之前先对齐。
    if (model.getValue() !== valueRef.current) {
      withProgrammaticWrite(programmaticRef, () => model.setValue(valueRef.current));
    }
    // 行号槽的 view zone / 悬浮按钮挂在编辑器上而不是 model 上，换 model 前先清掉，
    // 基线到达后按新文件重画。
    if (gutterTimerRef.current) clearTimeout(gutterTimerRef.current);
    gutterRef.current?.clear();
    baselineRef.current = null;
    actionableRef.current = false;
    withProgrammaticWrite(programmaticRef, () => editor.setModel(model));
    restoreViewState(path, editor);
    const detachCopy = attachCodeReferenceCopy(host, editor, path);
    return () => {
      detachCopy();
      if (editorRef.current) saveViewState(path, editorRef.current);
    };
  }, [path]);

  // 外部值变化（撤销 / 切换 / 程序化写入，如 file_create 后从磁盘重载）时同步到
  // 编辑器，避免回灌打断输入；同步后主动刷新行号槽，避免 setValue 仅触发防抖、
  // 与 git 基线刷新存在竞态导致新内容不立即按基线画红/绿行。
  useEffect(() => {
    const editor = editorRef.current;
    if (editor && editor.getValue() !== value) {
      withProgrammaticWrite(programmaticRef, () => editor.setValue(value));
      refreshGutterRef.current();
    }
  }, [value]);

  // 行号槽基线：打开文件 / 待审改动变化 / git 代次变化时重新拉取并重算装饰（必须在切 model
  // 的 effect 之后声明）。基线不变期间的输入走防抖重算。
  const { target, headChanged } = useEditorDiffBaseline(path, threadId, (next) => {
    baselineRef.current = next.baseline;
    actionableRef.current = next.actionable;
    refreshGutterRef.current();
  });
  changeRef.current = target.change;
  threadRef.current = target.threadId;

  // 保存态切换（dirty → 干净，或反之）时刷新：保存后才显示红行块与悬浮按钮。
  // 手动保存也会改变与对话基线的差异，顺带让改动汇总重算行数。
  useEffect(() => {
    refreshGutterRef.current();
    if (!dirty && threadRef.current && changeRef.current) {
      useEditChangesStore.getState().scheduleRefresh(threadRef.current);
    }
  }, [dirty]);

  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly });
  }, [readOnly]);

  // 引用 chip 回跳：当 revealRequest 命中本文件时滚到对应行并高亮选中。同一请求只执行一次，
  // 重新挂载或切回该文件时不重放已被执行过的旧请求（见 usePendingReveal）。
  useMonacoReveal(editorRef, path);

  return (
    <div className={`${DENSITY_FIXED_CLASS} flex h-full w-full flex-col`}>
      <PendingEditNotice target={target} headChanged={headChanged} />
      <div ref={hostRef} className={`${PANE_MONACO_CLASS} min-h-0 w-full flex-1`} />
    </div>
  );
}
