import React, { useEffect, useState } from "react";
import { CodeHighlighter, Think } from "@ant-design/x";
import { logger } from "../../platform/log";
import { openExternal } from "../../platform/shell";
import { openChatUrl, wantsDirectOpen } from "../../features/chat-peek/openFromChat";
import { getLocalFileUrl } from "../../utils/localFileUrl";
import { threadIdOfNode } from "../../features/chat/composerInsert";
import { mediaDataAttrs } from "../../features/media/menu/mediaTarget";
import {
  baseName,
  pathItem,
  resolveImageSource,
  srcItem,
} from "../../features/media/viewer/mediaSource";
import { openImageLightbox } from "./imageLightboxStore";
import { parseHrefPathRef, parseInlinePathRef } from "./localPathRef";
import { parseInlineWebUrl } from "./inlineWebUrl";
import { BARE_PATH_ATTR } from "../../features/chat/markdown-links/constants";
import { MarkdownPathLink } from "./MarkdownPathLink";
import { MarkdownWebLink } from "./MarkdownWebLink";
import { siteOrigin } from "./siteFavicon";
import {
  MarkdownTable,
  MarkdownTableCell,
  MarkdownTableHeaderCell,
} from "../../features/chat/markdown-table/MarkdownTable";
import { CellImageFallback } from "../../features/chat/markdown-table/CellImageFallback";
import { TableCellContext } from "../../features/chat/markdown-table/tableCellContext";
import {
  MARKDOWN_IMAGE_ALT_ATTR,
  MARKDOWN_IMAGE_SOURCE_ATTR,
} from "../../features/chat/markdown-table/constants";
import { ChartBlock } from "../../features/chat/chart/ChartBlock.lazy";
import { MarkdownPre } from "../../features/chat/chart/MarkdownPre";
import {
  isChartFence,
  StreamingOpenFenceContext,
  streamingFenceView,
} from "../../features/chat/chart/streamingCodeFence";
import { PLAIN_CODE_LANG } from "../../features/chat/markdown-code/constants";
import { CloudLink } from "../../features/knowledge-base/cloud-link/CloudLink";
import { isCloudLinkHref } from "../../features/knowledge-base/cloud-link/parseCloudLink";

export { StreamingOpenFenceContext };

/**
 * XMarkdown 渲染兜底：抛错时退化成纯文本，避免击穿 `WindowErrorBoundary`。
 *
 * `resetKey` 是**复位**依据。没有它时 `hasError` 一旦置真就永久锁死，流式过程中
 * 一帧半截的 markdown（未闭合的围栏 / 表格）把它打翻后，这条消息在本次会话里
 * 就再也回不到富文本，只能重启应用——这正是"有概率不渲染、输出纯 md 文本"的成因。
 * 调用方传"值得重试的时机"：流式期间传同一个常量（错了就先退化，不必每帧重试），
 * 流结束后传最终内容，让它复位重渲一次。
 */
export class MarkdownErrorBoundary extends React.Component<
  { fallback: React.ReactNode; children: React.ReactNode; resetKey?: string },
  { hasError: boolean; resetKey?: string }
> {
  state = { hasError: false, resetKey: this.props.resetKey };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  static getDerivedStateFromProps(
    props: { resetKey?: string },
    state: { hasError: boolean; resetKey?: string },
  ) {
    if (props.resetKey === state.resetKey) return null;
    return { hasError: false, resetKey: props.resetKey };
  }
  componentDidCatch(error: unknown) {
    // 之前这里什么都不记，于是线上只剩"这条消息变纯文本了"这一个现象，
    // 拿不到究竟是哪段内容、哪个渲染器抛的。
    logger.error("[markdown] 渲染失败，已退化为纯文本", error);
  }
  render() {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

// @ant-design/x 的 CodeHighlighter 底层是 react-syntax-highlighter(PrismLight)，
// 默认主题 `customOneLight`（one-light）自带语法高亮配色。我们**保留**这套
// 彩色高亮，只通过 `customStyle` 覆盖 `pre` 容器层的两件事：
//   1. background → 透明，露出外层 `.ant-codeHighlighter` 的系统背景；
//   2. color → `var(--fg)`，让**非高亮的纯文本**（不带 token span 的标识符 /
//      空白等）跟随系统前景色；带 token class 的 keyword/string/function 等
//      仍由各自内联色着色，高亮不受影响。
// `customStyle` 仅并入 `pre` 的 style，不替换 token 配色，因此不会重蹈"整体
// 黑白化导致高亮丢失"的覆辙。
const codeBlockCustomStyle: React.CSSProperties = {
  background: "transparent",
  margin: 0,
  color: "var(--fg)",
  textShadow: "none",
};

const CODE_HIGHLIGHT_PROPS = { customStyle: codeBlockCustomStyle };

/** Prism 分词按代码全文计费；按 (lang, code) memo，在写块逐帧重渲时内容没变就不重算。 */
const HighlightedCode = React.memo(function HighlightedCode({
  lang,
  code,
}: {
  lang: string;
  code: string;
}) {
  return React.createElement(CodeHighlighter, {
    lang,
    children: code,
    highlightProps: CODE_HIGHLIGHT_PROPS,
  });
});

/** x-markdown 标为 `streamStatus: "loading"` 的未闭合围栏显示占位；```stabledge-chart 闭合后交给 `ChartBlock`。 */
const CodeBlock: React.FC<any> = (props) => {
  const { className, children, block, streamStatus } = props;
  const openFence = React.useContext(StreamingOpenFenceContext);
  const lang = className?.match(/language-(\w+)/)?.[1] || (block ? PLAIN_CODE_LANG : "");
  if (typeof children !== "string") return null;
  const chart = Boolean(block) && isChartFence(className);
  const pending = block && streamStatus === "loading" ? streamingFenceView(chart, openFence) : null;
  if (pending) return pending;
  const highlighted = React.createElement(HighlightedCode, { lang, code: children });
  if (chart) return React.createElement(ChartBlock, { source: children, rawBlock: highlighted });
  const pathRef = block ? null : parseInlinePathRef(children);
  if (!pathRef) return highlighted;
  return React.createElement(MarkdownPathLink, {
    target: pathRef,
    variant: "code",
    children,
    fallback: highlighted,
  });
};

/** 对话里的行内代码：整段是网址时渲染成网址链接（原文含端口照显），其余同 {@link CodeBlock}。 */
const ChatCodeBlock: React.FC<{ children?: unknown; block?: boolean }> = (props) => {
  const { children, block } = props;
  const code = !block && typeof children === "string" ? children : null;
  const href = code === null ? null : parseInlineWebUrl(code);
  if (code === null || !href) return React.createElement(CodeBlock, props);
  return React.createElement(MarkdownWebLink, { href, variant: "code", children: code });
};

function createMarkdownLink(
  openUrl: (href: string, e: React.MouseEvent) => Promise<void>,
): React.FC<any> {
  return function MarkdownLink({
    href,
    children,
    domNode,
    streamStatus: _streamStatus,
    [BARE_PATH_ATTR]: barePath,
    ...props
  }) {
    // 知识库云盘链接：单独成段显示卡片、句中显示 chip，uuid 非法时是普通文本（见 CloudLink）。
    if (typeof href === "string" && isCloudLinkHref(href)) {
      return React.createElement(CloudLink, { href, domNode, children });
    }
    const anchor = React.createElement(
      "a",
      {
        ...props,
        href,
        onClick: (e: React.MouseEvent) => {
          e.preventDefault();
          if (href) openUrl(href, e).catch(() => window.open(href, "_blank"));
        },
        className: "text-brand-500 hover:underline cursor-pointer",
      },
      children,
    );
    const pathRef = typeof href === "string" ? parseHrefPathRef(href) : null;
    // 正文裸路径（`barePath` 扩展）不存在时只是一段文字，不该变成点了没反应的链接。
    const fallback =
      barePath === undefined ? anchor : React.createElement(React.Fragment, null, children);
    if (!pathRef) return fallback;
    return React.createElement(MarkdownPathLink, {
      target: pathRef,
      variant: "link",
      children,
      fallback,
    });
  };
}

const MarkdownLink = createMarkdownLink((href) => openExternal(href));
const ChatPlainLink = createMarkdownLink((href, e) =>
  openChatUrl(href, { direct: wantsDirectOpen(e) }),
);

/** 对话消息里的网址：带站点图标与名称的链接（见 {@link MarkdownWebLink}）；本机路径与其它协议同普通链接。 */
const ChatMarkdownLink: React.FC<any> = (props) => {
  const { href, children, domNode: _domNode, streamStatus: _streamStatus, ...rest } = props;
  if (typeof href === "string" && siteOrigin(href) && !parseHrefPathRef(href)) {
    return React.createElement(MarkdownWebLink, { href, anchorProps: rest, children });
  }
  return React.createElement(ChatPlainLink, props);
};

/**
 * 对话 Markdown 图片统一入口。
 *
 * agent 输出既可能是 CSP 允许的资源 URL，也可能是工作区相对路径 / 本机绝对路径。
 * 浏览器无法从 Tauri 页面直接加载后两者，所以通过现有宿主命令转成 data URL。未知或
 * 未授权协议一律不加载，避免把 `javascript:` 或任意远程跟踪图原样交给 DOM。
 * 解析规则与媒体查看器枚举整段对话图片共用（`resolveImageSource`），保证去重键一致。
 */
const resolveMarkdownImageSource = resolveImageSource;
const FALLBACK_IMAGE_NAME = "image";

const MarkdownImage: React.FC<any> = ({
  src = "",
  alt = "",
  title,
  className,
  children: _children,
  domNode: _domNode,
  streamStatus: _streamStatus,
  ...props
}) => {
  const source = String(src);
  const inTableCell = React.useContext(TableCellContext);
  const sourceAttrs = { [MARKDOWN_IMAGE_SOURCE_ATTR]: source, [MARKDOWN_IMAGE_ALT_ATTR]: alt };
  const resolved = resolveMarkdownImageSource(source);
  const [displaySrc, setDisplaySrc] = useState(resolved.direct ?? "");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const next = resolveMarkdownImageSource(source);
    setFailed(false);
    setDisplaySrc(next.direct ?? "");
    if (!next.localPath) return () => undefined;
    void getLocalFileUrl(next.localPath)
      .then((url) => {
        if (active) setDisplaySrc(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [source]);

  if (failed || (!displaySrc && !resolved.localPath)) {
    if (inTableCell) return React.createElement(CellImageFallback, { source, alt });
    return React.createElement(
      "span",
      {
        ...sourceAttrs,
        className: "text-caption text-fg-muted",
        role: "img",
        "aria-label": alt || undefined,
      },
      alt || source,
    );
  }

  const name = alt || title || baseName(source) || FALLBACK_IMAGE_NAME;
  const item = resolved.localPath
    ? pathItem(resolved.localPath, "image", name)
    : srcItem(displaySrc, name);
  return React.createElement("img", {
    ...props,
    ...mediaDataAttrs(item),
    ...sourceAttrs,
    src: displaySrc || undefined,
    alt,
    title,
    loading: "lazy",
    decoding: "async",
    referrerPolicy: "no-referrer",
    draggable: false,
    className: [
      "my-2 h-auto max-h-[70vh] max-w-full cursor-zoom-in rounded-lg object-contain",
      className,
    ]
      .filter(Boolean)
      .join(" "),
    onError: () => setFailed(true),
    onClick: (event: React.MouseEvent<HTMLImageElement>) => {
      if (!displaySrc) return;
      openImageLightbox({
        name: item.name,
        path: resolved.localPath,
        src: displaySrc,
        threadId: threadIdOfNode(event.currentTarget),
      });
    },
  });
};

/**
 * DOMPurify 默认会在自定义 `img` / `a` 组件收到 props 之前删掉 `file:` / Windows 路径。
 * `src` 保留原值，真正的协议白名单由 `MarkdownImage` 统一执行；`href` 仍走 URI 白名单，
 * 只在 DOMPurify 默认规则上额外放行 `file:`、盘符路径（marked 会把 `\` 编码成 `%5C`）与知识库云盘链接 `stabledge-cloud:`。
 */
export const markdownDomPurifyConfig = {
  ADD_URI_SAFE_ATTR: ["src"],
  ALLOWED_URI_REGEXP:
    /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|file|stabledge-cloud):|[a-z]:(?:[\\/]|%5c)|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
};

export const markdownComponents: Record<string, any> = {
  pre: MarkdownPre,
  code: CodeBlock,
  think: Think,
  a: MarkdownLink,
  img: MarkdownImage,
  table: MarkdownTable,
  th: MarkdownTableHeaderCell,
  td: MarkdownTableCell,
};

/** 对话里标题整体降几级：`#` / `##` 在气泡里太大，层级顺序保留，最深压到 h6。 */
const CHAT_HEADING_DEMOTION = 2;
const MAX_HEADING_LEVEL = 6;

function demotedHeading(level: number): React.FC<any> {
  const tag = `h${Math.min(level + CHAT_HEADING_DEMOTION, MAX_HEADING_LEVEL)}`;
  return function ChatHeading({ domNode: _domNode, streamStatus: _streamStatus, ...props }) {
    return React.createElement(tag, props);
  };
}

const chatHeadingComponents = Object.fromEntries(
  Array.from({ length: MAX_HEADING_LEVEL }, (_, index) => [
    `h${index + 1}`,
    demotedHeading(index + 1),
  ]),
);

/**
 * 对话消息专用：网址点击走临时预览窗，标题降级；公告、编辑器预览、agent 写出的文档
 * 等其它场景继续用 `markdownComponents`，标题照原样。
 */
export const chatMarkdownComponents: Record<string, any> = {
  ...markdownComponents,
  ...chatHeadingComponents,
  code: ChatCodeBlock,
  a: ChatMarkdownLink,
};
