import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { inlineHtmlResourcesWithDeps, type HtmlInlineReaders } from "./htmlInline";
import { HtmlPreviewNotices } from "./HtmlPreviewNotices";
import { HTML_PREVIEW_SANDBOX } from "../../../features/editor/html-annotations/constants";
import { HtmlAnnotationLayer } from "../../../features/editor/html-annotations/HtmlAnnotationLayer";
import type { TextCommentRequest } from "../../../features/editor/html-annotations/useTextCommentRequest";
import {
  HtmlSelectionToolbar,
  textCommentRequestOf,
  useScriptFrameSelection,
  useStaticFrameSelection,
} from "../../../features/editor/html-selection-toolbar";
import { HTML_SCRIPT_FRAME_SANDBOX } from "../../../features/editor/html-script-preview/constants";
import { HtmlScriptIssues } from "../../../features/editor/html-script-preview/HtmlScriptIssues";
import { HtmlScriptPreviewBar } from "../../../features/editor/html-script-preview/HtmlScriptPreviewBar";
import {
  SCRIPT_BAR_STATE,
  useScriptFrame,
} from "../../../features/editor/html-script-preview/useScriptFrame";
import {
  FREEZE_STATUS,
  useCommentFreeze,
} from "../../../features/editor/html-script-preview/useCommentFreeze";
import {
  registerInlinePreview,
  setInlinePreviewDeps,
  unregisterInlinePreview,
} from "../../../features/editor/disk-sync/inlinePreviewRegistry";

/** 边写边看时不必每个按键都重新读盘内联。 */
const RERENDER_DEBOUNCE_MS = 300;

// 样式表需要完整内容才能内联；先经 statSize 限到单个 5 MB 以内再整读，所以这里保留整读。
const readers: HtmlInlineReaders = {
  readDataUrl: (path: string) => invokeCmd(CMD.FS_READ_AS_DATA_URL, { path }),
  readText: (path: string) => invokeCmd(CMD.FS_READ_TEXT, { path }),
  statSize: async (path: string) => (await invokeCmd(CMD.FS_STAT, { path })).size,
};

interface ScrollPosition {
  x: number;
  y: number;
}

function readScroll(iframe: HTMLIFrameElement | null): ScrollPosition | null {
  try {
    const win = iframe?.contentWindow;
    return win ? { x: win.scrollX, y: win.scrollY } : null;
  } catch {
    return null;
  }
}

/**
 * HTML 直接渲染，两种 frame 叠在同一个容器里：
 * - 静态 frame：相对资源内联后放进无脚本沙箱 iframe（sandbox 只放开同源，`HTML_PREVIEW_SANDBOX`），
 *   供注释层读 DOM 做命中；没有脚本、关了「运行脚本」、脚本预览起不来时显示它；评论时它装脚本页交回的冻结快照（`useCommentFreeze`）。
 * - 脚本 frame（0.4.5）：页面有脚本时从宿主的独立回环端口加载（`useScriptFrame`），sandbox 为
 *   `HTML_SCRIPT_FRAME_SANDBOX`，与主窗口不同源，碰不到宿主。顶部预览条控制开关、联网与重新运行。
 *
 * 刷新只换同一个 iframe 的 srcDoc（注释层的 load / 尺寸监听挂在这个元素上，不能重建）：
 * - 正文变化、或磁盘同步发现内联过的 CSS / 图片变了（nonce）都走同一个防抖重算；
 * - 替换前记下滚动位置，新文档 load 后恢复；
 * - 注释层正在截图或评论框开着时暂缓替换，新内容挂起，结束后再换。
 *
 * 静态 frame 一直挂着、照常刷新：脚本 frame 失败或进入评论时可以立即切过去。
 *
 * 每次替换都记下生成这份文档的源文本（含挂起后才换上的），注释层拿它做行号反查：
 * 按「预览此刻实际显示的内容」算，而不是编辑器里已经又改过的缓冲区。
 *
 * 不在注释模式时选中文字弹出选区浮条（`HtmlSelectionToolbar`）：静态 frame 宿主直接读选区，
 * 脚本 frame 靠 bridge 的 `selection` 消息；「进行注释」把选区交给注释层开评论框（脚本页先冻结）。
 */
export function HtmlPreview({
  path,
  content,
  diskContent,
  dirty = false,
}: {
  path: string;
  content: string;
  /** 磁盘原文：判定页面要不要跑脚本用它，缺省时退回 `content`。 */
  diskContent?: string;
  /** 编辑器里有未保存修改：注释的行号标 approx。 */
  dirty?: boolean;
}) {
  const { t } = useTranslation("editor");
  const scriptFrameRef = useRef<HTMLIFrameElement | null>(null);
  const script = useScriptFrame(path, content, diskContent, scriptFrameRef);
  const [annotating, setAnnotating] = useState(false);
  const scriptRunning = script.src !== null && script.barState === SCRIPT_BAR_STATE.RUNNING;
  const origin = script.session.origin;
  const freeze = useCommentFreeze(scriptFrameRef, origin, scriptRunning, annotating);
  // 评论时静态 iframe 放冻结快照；快照到之前仍显示活页面，拿不到就用静态内容。
  const frozenDoc = annotating ? freeze.html : null;
  const showScript = scriptRunning && (!annotating || freeze.status === FREEZE_STATUS.FREEZING);
  const [doc, setDoc] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [refreshHeld, setRefreshHeld] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [textRequest, setTextRequest] = useState<TextCommentRequest | null>(null);
  const staticSelection = useStaticFrameSelection(
    iframeRef,
    doc !== null && !annotating && !showScript,
  );
  const scriptSelection = useScriptFrameSelection(
    scriptFrameRef,
    origin,
    showScript && !annotating,
  );
  const docRef = useRef<string | null>(null);
  const holdRef = useRef(false);
  const pendingDocRef = useRef<{ html: string; path: string; source: string } | null>(null);
  const renderedSourceRef = useRef<{ path: string; source: string } | null>(null);
  const scrollRef = useRef<ScrollPosition | null>(null);
  const registryIdRef = useRef<number | null>(null);
  const docPathRef = useRef<string | null>(null);

  // 只在同一文件内刷新时恢复滚动；换文件从顶部开始。
  const applyDoc = useCallback((html: string, forPath: string, source: string) => {
    renderedSourceRef.current = { path: forPath, source };
    if (html === docRef.current) return;
    scrollRef.current = docPathRef.current === forPath ? readScroll(iframeRef.current) : null;
    docRef.current = html;
    docPathRef.current = forPath;
    setDoc(html);
  }, []);

  useEffect(() => {
    const id = registerInlinePreview(() => setNonce((value) => value + 1));
    registryIdRef.current = id;
    return () => {
      unregisterInlinePreview(id);
      registryIdRef.current = null;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const timer = setTimeout(
      () => {
        void inlineHtmlResourcesWithDeps(content, path, readers)
          .catch(() => ({ html: content, deps: [] as string[] }))
          .then(({ html, deps }) => {
            if (!alive) return;
            if (registryIdRef.current !== null) {
              void setInlinePreviewDeps(registryIdRef.current, deps);
            }
            if (holdRef.current && docRef.current !== null) {
              pendingDocRef.current = { html, path, source: content };
              setRefreshHeld(true);
              return;
            }
            applyDoc(html, path, content);
          });
      },
      docRef.current === null ? 0 : RERENDER_DEBOUNCE_MS,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [path, content, nonce, applyDoc]);

  const onHoldRefresh = useCallback(
    (held: boolean) => {
      holdRef.current = held;
      if (held) return;
      const pendingDoc = pendingDocRef.current;
      pendingDocRef.current = null;
      setRefreshHeld(false);
      if (pendingDoc !== null) applyDoc(pendingDoc.html, pendingDoc.path, pendingDoc.source);
    },
    [applyDoc],
  );

  // 只认当前文件的源文本：刚换文件、新文档还没渲染时不拿上一个文件的去反查。
  const pathRef = useRef(path);
  pathRef.current = path;
  const getRenderedSource = useCallback(() => {
    const rendered = renderedSourceRef.current;
    return rendered && rendered.path === pathRef.current ? rendered.source : null;
  }, []);

  const onFrameLoad = () => {
    const scroll = frozenDoc !== null ? freeze.scroll : scrollRef.current;
    scrollRef.current = null;
    if (!scroll) return;
    try {
      iframeRef.current?.contentWindow?.scrollTo(scroll.x, scroll.y);
    } catch {
      // 读写不到就停在顶部。
    }
  };

  if (doc === null) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 size={18} className="animate-spin text-fg-muted" />
      </div>
    );
  }
  const title = t("file.htmlPreviewTitle", { name: path.split(/[\\/]/).pop() ?? path });
  return (
    <div className="flex h-full w-full flex-col">
      {script.hasScript && (
        <HtmlScriptPreviewBar frame={script} freeze={annotating && scriptRunning ? freeze : null} />
      )}
      {showScript && <HtmlScriptIssues path={path} issues={script.issues} />}
      <HtmlPreviewNotices refreshHeld={refreshHeld} />
      <div ref={stageRef} className="relative min-h-0 w-full flex-1">
        <iframe
          ref={iframeRef}
          title={title}
          data-testid="html-preview"
          sandbox={HTML_PREVIEW_SANDBOX}
          srcDoc={frozenDoc ?? doc}
          onLoad={onFrameLoad}
          className={`h-full w-full border-0 bg-preview-paper ${showScript ? "invisible" : ""}`}
        />
        {script.src !== null && (
          <iframe
            ref={scriptFrameRef}
            title={title}
            data-testid="html-preview-script"
            sandbox={HTML_SCRIPT_FRAME_SANDBOX}
            allow=""
            referrerPolicy="no-referrer"
            src={script.src}
            className={`absolute inset-0 h-full w-full border-0 bg-preview-paper ${showScript ? "" : "invisible"}`}
          />
        )}
        <HtmlAnnotationLayer
          iframeRef={iframeRef}
          path={path}
          onHoldRefresh={onHoldRefresh}
          onActiveChange={setAnnotating}
          getSource={getRenderedSource}
          dirty={dirty || frozenDoc !== null}
          textRequest={textRequest}
          onTextRequestDone={() => setTextRequest(null)}
        />
        <HtmlSelectionToolbar
          selection={annotating ? null : showScript ? scriptSelection : staticSelection}
          path={path}
          containerRef={stageRef}
          onComment={(snapshot, newChat) => setTextRequest(textCommentRequestOf(snapshot, newChat))}
          getSource={getRenderedSource}
          dirty={dirty}
        />
      </div>
    </div>
  );
}
