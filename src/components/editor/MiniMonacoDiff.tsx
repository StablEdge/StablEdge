// monacoEnv 必须在任何 monaco API 使用前 import（装配离线 worker）。
import "../../platform/monacoEnv";
import * as monaco from "monaco-editor";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { languageForPath } from "./languageMap";
import { estimateMiniDiffHeight, heightScheduler, stabilizeMiniDiffHeight } from "./miniDiffHeight";
import { disposeModelsLater } from "./deferredModelDispose";
import { safeDisposeAll } from "./safeDispose";
import { createSharedThemeObserver } from "./sharedThemeObserver";
import {
  MINI_DIFF_FONT_SIZE,
  MINI_DIFF_LINE_HEIGHT,
  MINI_DIFF_MAX_HEIGHT,
  MONACO_FONT_FAMILY,
} from "./constants";

const THEME_DARK = "vs-dark";
const THEME_LIGHT = "vs";
/** Monaco diff 样式表自带的新增行类，普通编辑器里同样生效，与 diff 视图同色。 */
const INSERTED_LINE_CLASS = "line-insert";
const INSERTED_MARGIN_CLASS = "gutter-insert";

function currentTheme(): string {
  return document.documentElement.classList.contains("dark") ? THEME_DARK : THEME_LIGHT;
}

interface MiniMonacoDiffProps {
  path: string;
  original: string;
  modified: string;
  /** 撑到完整内容高度（不裁切、不加渐变）；默认裁到 {@link MINI_DIFF_MAX_HEIGHT}。 */
  expanded?: boolean;
  /** 内容是否超出裁切上限——调用方据此决定要不要给"展开"入口。 */
  onOverflowChange?: (overflow: boolean) => void;
  /** 片段首行在文件中的行号；给出时按文件真实行号显示行号列，省略则不显示。 */
  firstLine?: number;
  /** 外框样式；对话卡片里改为无描边的雾块外框。 */
  frameClassName?: string;
}

const MINI_FRAME_DEFAULT_CLASS = "rounded border border-line";

function lineNumberOptions(firstLine: number | undefined): monaco.editor.IEditorOptions {
  if (!firstLine) return { lineNumbers: "off" };
  return { lineNumbers: (n: number) => String(n + firstLine - 1), lineNumbersMinChars: 3 };
}

/** 两种视图共用的只读外观：小字号、无小地图、内部不滚动。 */
const SHARED_OPTIONS: monaco.editor.IEditorOptions = {
  readOnly: true,
  // 高度由 contentHeight 单向写入。automaticLayout 会观察宿主尺寸再改
  // contentHeight，和下面的 host style 构成同步反馈环。
  automaticLayout: false,
  minimap: { enabled: false },
  glyphMargin: false,
  // 正文的左缩进走这里，而不是给容器加 padding：容器 padding 会把红删绿增的
  // 整行底色一起内缩，两边露出没染色的白边；而 `lineDecorationsWidth` 撑开的是
  // 编辑器内部的 margin 层（`contentLeft = decorationsLeft + lineDecorationsWidth`），
  // diff 行的 `marginClassName`（gutter-insert/gutter-delete）会拿和整行底色同一个
  // `--vscode-diffEditor-*LineBackground` 把它染上，于是色带齐边、只有文字缩进。
  lineDecorationsWidth: 6,
  folding: false,
  overviewRulerLanes: 0,
  fontSize: MINI_DIFF_FONT_SIZE,
  fontFamily: MONACO_FONT_FAMILY,
  lineHeight: MINI_DIFF_LINE_HEIGHT,
  scrollBeyondLastLine: false,
  // 内部不滚动：隐藏滚动条且不消费滚轮，由外层容器裁切 + 渐变遮罩处理溢出。
  scrollbar: {
    vertical: "hidden",
    horizontal: "hidden",
    handleMouseWheel: false,
    alwaysConsumeMouseWheel: false,
  },
  contextmenu: false,
};

/** 宿主高度：先按行数估算，挂载后改用编辑器实测值（去抖动见 `stabilizeMiniDiffHeight`）。 */
function useContentHeight(original: string, modified: string) {
  const [contentHeight, setContentHeight] = useState(() =>
    estimateMiniDiffHeight(original, modified),
  );
  const lastHeightRef = useRef(contentHeight);
  const applyMeasured = useCallback((measured: number) => {
    const next = stabilizeMiniDiffHeight(lastHeightRef.current, measured);
    if (next === lastHeightRef.current) return;
    lastHeightRef.current = next;
    setContentHeight(next);
  }, []);
  return [contentHeight, applyMeasured] as const;
}

const themeObserver = createSharedThemeObserver(() => monaco.editor.setTheme(currentTheme()));
const watchTheme = themeObserver.retain;

/**
 * 工具卡片里的内嵌迷你 diff：行内（inline）只读 diff，红删绿增，小字号、无小地图，
 * 行号列只在给出 `firstLine` 时出现。内部**禁止横/竖滚动**——Monaco 按完整内容高度铺开，由外层容器控制裁切。
 *
 * 默认裁到**最多约 4.5 行**、底部渐变遮罩淡出（对齐"超过固定行数的输入气泡"），
 * 免得一次大改动把整个对话冲掉；`expanded` 时撑到完整内容高度，就地看全部改动。
 * 完整编辑/审阅仍在右侧富编辑器。
 *
 * 原文为空（新建文件）时不走 diff 编辑器：Monaco 的 diff 算法把空原文当成「一行空行
 * 被整段替换」，行内视图会多出一条红色空删除行；改用只读编辑器把全部行标成新增。
 *
 * 高度必须由我们单向写宿主，且流式 `tool_delta` 只 `setValue`、不拆实例：
 * `automaticLayout` + 每帧重建会让 contentHeight 和宿主高度同步互喂，打进
 * `Maximum update depth exceeded`，编辑器标签也会停在 loading。
 */
export function MiniMonacoDiff(props: MiniMonacoDiffProps) {
  return props.original === "" ? <MiniInsertView {...props} /> : <MiniDiffView {...props} />;
}

function MiniDiffView({
  path,
  original,
  modified,
  expanded = false,
  onOverflowChange,
  firstLine,
  frameClassName,
}: MiniMonacoDiffProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const originalModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const modifiedModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const originalRef = useRef(original);
  const modifiedRef = useRef(modified);
  const firstLineRef = useRef(firstLine);
  originalRef.current = original;
  modifiedRef.current = modified;
  firstLineRef.current = firstLine;
  const [contentHeight, applyMeasured] = useContentHeight(original, modified);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const lang = languageForPath(path);
    const originalModel = monaco.editor.createModel(originalRef.current, lang);
    const modifiedModel = monaco.editor.createModel(modifiedRef.current, lang);
    originalModelRef.current = originalModel;
    modifiedModelRef.current = modifiedModel;
    const diff = monaco.editor.createDiffEditor(host, {
      ...SHARED_OPTIONS,
      theme: currentTheme(),
      originalEditable: false,
      renderSideBySide: false,
      // inline 模式下 Monaco 仍会实例化「原文」编辑器，宽度取
      // `Math.max(5, layoutInfoDecorationsLeft)`——我们关了行号和行装饰宽度，于是
      // 被兜成一条 5px 的空白死条杵在正文左边。compactMode 会让它走
      // `inlineViewHideOriginalLineNumbers` 分支把宽度归零；顺带把未变更区域的折叠
      // 控件换成紧凑版（首尾两块直接省略），正合这种卡片内小视图。
      compactMode: true,
      ...lineNumberOptions(firstLineRef.current),
      // 左侧那一竖列 +/- 与「还原此改动」箭头一并去掉：红删绿增的底色已经说明了
      // 增删，而这块 diff 是只读的，还原箭头点了也没有意义，只是在挤压正文。
      renderIndicators: false,
      renderMarginRevertIcon: false,
      renderGutterMenu: false,
      renderOverviewRuler: false,
      hideUnchangedRegions: { enabled: true, contextLineCount: 1, minimumLineCount: 2 },
    });
    diffRef.current = diff;
    diff.setModel({ original: originalModel, modified: modifiedModel });

    // inline diff 下被删除旧行以 view zone 渲染在 modified 编辑器内，其 contentHeight 即整块
    // 所需高度；host 取完整高度铺开（无内部滚动），外层容器再裁切到上限。
    const modifiedEditor = diff.getModifiedEditor();
    const height = heightScheduler(() => applyMeasured(modifiedEditor.getContentHeight()));
    const diffSub = diff.onDidUpdateDiff(height.schedule);
    const sizeSub = modifiedEditor.onDidContentSizeChange(height.schedule);
    diff.layout();
    height.schedule();

    const ro = new ResizeObserver(() => diff.layout());
    ro.observe(host);
    const releaseTheme = watchTheme();

    return () => {
      height.cancel();
      ro.disconnect();
      releaseTheme();
      diffRef.current = null;
      originalModelRef.current = null;
      modifiedModelRef.current = null;
      safeDisposeAll([diffSub, sizeSub, diff]);
      disposeModelsLater([originalModel, modifiedModel]);
    };
  }, [path, applyMeasured]);

  useEffect(() => {
    const orig = originalModelRef.current;
    const mod = modifiedModelRef.current;
    if (!orig || !mod) return;
    if (orig.getValue() !== original) orig.setValue(original);
    if (mod.getValue() !== modified) mod.setValue(modified);
  }, [original, modified]);

  // 行号来自工具结果，常在实例创建之后才到。
  useEffect(() => {
    diffRef.current?.updateOptions(lineNumberOptions(firstLine));
  }, [firstLine]);

  return (
    <MiniFrame
      frameClassName={frameClassName}
      hostRef={hostRef}
      contentHeight={contentHeight}
      expanded={expanded}
      onOverflowChange={onOverflowChange}
    />
  );
}

function MiniInsertView({
  path,
  modified,
  expanded = false,
  onOverflowChange,
  firstLine,
  frameClassName,
}: MiniMonacoDiffProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<monaco.editor.ITextModel | null>(null);
  const modifiedRef = useRef(modified);
  const firstLineRef = useRef(firstLine);
  modifiedRef.current = modified;
  firstLineRef.current = firstLine;
  const [contentHeight, applyMeasured] = useContentHeight("", modified);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const model = monaco.editor.createModel(modifiedRef.current, languageForPath(path));
    modelRef.current = model;
    const editor = monaco.editor.create(host, {
      ...SHARED_OPTIONS,
      model,
      theme: currentTheme(),
      ...lineNumberOptions(firstLineRef.current),
      renderLineHighlight: "none",
      hideCursorInOverviewRuler: true,
      overviewRulerBorder: false,
    });
    editorRef.current = editor;

    const inserted = editor.createDecorationsCollection();
    const paint = () =>
      inserted.set([
        {
          range: new monaco.Range(1, 1, model.getLineCount(), 1),
          options: {
            isWholeLine: true,
            className: INSERTED_LINE_CLASS,
            marginClassName: INSERTED_MARGIN_CLASS,
          },
        },
      ]);
    paint();
    const contentSub = model.onDidChangeContent(paint);

    const height = heightScheduler(() => applyMeasured(editor.getContentHeight()));
    const sizeSub = editor.onDidContentSizeChange(height.schedule);
    editor.layout();
    height.schedule();

    const ro = new ResizeObserver(() => editor.layout());
    ro.observe(host);
    const releaseTheme = watchTheme();

    return () => {
      height.cancel();
      ro.disconnect();
      releaseTheme();
      editorRef.current = null;
      modelRef.current = null;
      inserted.clear();
      safeDisposeAll([contentSub, sizeSub, editor]);
      disposeModelsLater([model]);
    };
  }, [path, applyMeasured]);

  useEffect(() => {
    const model = modelRef.current;
    if (model && model.getValue() !== modified) model.setValue(modified);
  }, [modified]);

  useEffect(() => {
    editorRef.current?.updateOptions(lineNumberOptions(firstLine));
  }, [firstLine]);

  return (
    <MiniFrame
      frameClassName={frameClassName}
      hostRef={hostRef}
      contentHeight={contentHeight}
      expanded={expanded}
      onOverflowChange={onOverflowChange}
    />
  );
}

function MiniFrame({
  frameClassName = MINI_FRAME_DEFAULT_CLASS,
  hostRef,
  contentHeight,
  expanded,
  onOverflowChange,
}: {
  frameClassName?: string;
  hostRef: RefObject<HTMLDivElement | null>;
  contentHeight: number;
  expanded: boolean;
  onOverflowChange?: (overflow: boolean) => void;
}) {
  const overflow = contentHeight > MINI_DIFF_MAX_HEIGHT + 1;

  // 经 ref 转发：调用方多半传内联箭头函数，直接进依赖会每次渲染都重跑回调。
  const overflowCbRef = useRef(onOverflowChange);
  useEffect(() => {
    overflowCbRef.current = onOverflowChange;
  }, [onOverflowChange]);
  useEffect(() => {
    overflowCbRef.current?.(overflow);
  }, [overflow]);

  return (
    <div
      style={{ height: expanded ? contentHeight : Math.min(contentHeight, MINI_DIFF_MAX_HEIGHT) }}
      className={`relative w-full overflow-hidden ${frameClassName}`}
    >
      {/* 不加 padding：横向缩进由编辑器的 lineDecorationsWidth 负责（见上），竖向由
          contentHeight 精确控制，加了会和裁切上限打架。 */}
      <div ref={hostRef} style={{ height: contentHeight }} />
      {overflow && !expanded && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.6em] bg-gradient-to-t from-white dark:from-[#1e1e1e] to-transparent" />
      )}
    </div>
  );
}
