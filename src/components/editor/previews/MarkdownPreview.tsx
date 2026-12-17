import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ListTree } from "../../../shared/ui/icons";
import { XMarkdown } from "@ant-design/x-markdown";
import {
  MarkdownErrorBoundary,
  markdownComponents,
  markdownDomPurifyConfig,
} from "../../Chat/markdownConfig";
import { markdownMathConfig } from "../../../features/chat/markdown-math/markdownMath";
import {
  joinAnnotations,
  splitAnnotations,
  type MarkdownAnnotation,
} from "../../../features/editor/markdown-annotations/annotationFormat";
import { MarkdownAnnotationLayer } from "../../../features/editor/markdown-annotations/MarkdownAnnotationLayer";
import { useMarkdownReveal } from "../../../features/editor/markdown-reveal/useMarkdownReveal";
import {
  shouldRenderProgressively,
  splitMarkdownChunks,
  useProgressiveReveal,
} from "./progressiveMarkdown";

const MarkdownChunk = memo(function MarkdownChunk({ content }: { content: string }) {
  return (
    <XMarkdown
      content={content}
      components={markdownComponents}
      dompurifyConfig={markdownDomPurifyConfig}
      config={markdownMathConfig}
    />
  );
});

interface MarkdownHeading {
  id: string;
  level: number;
  text: string;
}

function sameHeadings(a: readonly MarkdownHeading[], b: readonly MarkdownHeading[]): boolean {
  return (
    a.length === b.length &&
    a.every((heading, index) => heading.level === b[index].level && heading.text === b[index].text)
  );
}

function scrollHeadingIntoView(article: HTMLElement | null, index: number): void {
  article
    ?.querySelector<HTMLElement>(`[data-markdown-heading-index="${index}"]`)
    ?.scrollIntoView({ behavior: "smooth", block: "start" });
}

export interface MarkdownPreviewProps {
  content: string;
  /** 文件路径；选区 / 备注复制到对话时作为出处写入。 */
  path?: string;
  /** 备注变更后的完整文件内容；不传时备注只读。 */
  onContentChange?: (content: string) => void;
  /** 文件有未保存修改时不让把标注发给 Agent（它读的是磁盘上的文件）。 */
  dirty?: boolean;
  /** 大文档分块渲染时，所有块都显示完后调用一次（不分块时不调）；外部要跳到某个标题时据此重新定位。 */
  onRevealComplete?: () => void;
}

/** Markdown 预览：复用对话区同款渲染配置与异常兜底；文件末尾的备注块不渲染，改画成高亮。 */
export function MarkdownPreview({
  content,
  path,
  onContentChange,
  dirty,
  onRevealComplete,
}: MarkdownPreviewProps) {
  const { t } = useTranslation("editor");
  const articleRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const blocksRef = useRef<HTMLDivElement>(null);
  const [headings, setHeadings] = useState<MarkdownHeading[]>([]);
  const { body, annotations } = useMemo(() => splitAnnotations(content), [content]);
  // 大文档分块渲染（见 progressiveMarkdown.ts）。是否分块只在挂载时定一次，之后的编辑不重播。
  const [progressive] = useState(() => shouldRenderProgressively(body));
  const chunks = useMemo(
    () => (progressive ? splitMarkdownChunks(body) : [body]),
    [progressive, body],
  );
  const { shown, complete } = useProgressiveReveal(chunks.length, progressive, blocksRef);
  // 对话里点 Agent 的改动打开本文件时，滚到改动行并闪烁。
  useMarkdownReveal({ path, articleRef, scrollRef, body, ready: complete });
  const pendingHeadingRef = useRef<number | null>(null);
  const onRevealCompleteRef = useRef(onRevealComplete);
  onRevealCompleteRef.current = onRevealComplete;
  const onAnnotationsChange = onContentChange
    ? (next: MarkdownAnnotation[]) => onContentChange(joinAnnotations(body, next))
    : undefined;

  useLayoutEffect(() => {
    const article = articleRef.current;
    if (!article) return;

    let frame: number | null = null;
    const headingElements = () =>
      Array.from(article.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"));
    // 标题序号属性在 DOM 一变就同步打上：外部（如文本知识库）按 `data-markdown-heading-index`
    // 定位标题，它在自己的下一帧里查，若等到这里的 rAF 才打标记就会落空。只改属性，不触发观察器。
    const tagHeadings = () =>
      headingElements().forEach((element, index) => {
        element.id = `markdown-heading-${index}`;
        element.dataset.markdownHeadingIndex = String(index);
        element.classList.add("scroll-mt-5");
      });
    const collectHeadings = () => {
      frame = null;
      const next = headingElements().map((element, index) => ({
        id: `markdown-heading-${index}`,
        level: Number(element.tagName.slice(1)),
        text: element.textContent?.trim() || `#${index + 1}`,
      }));
      setHeadings((current) => (sameHeadings(current, next) ? current : next));
    };

    tagHeadings();
    collectHeadings();
    // 合并同一帧内的多次 DOM 变化：分块追加、XMarkdown 异步渲染时，大纲状态每帧最多重算一次。
    const observer = new MutationObserver(() => {
      tagHeadings();
      if (frame === null) frame = window.requestAnimationFrame(collectHeadings);
    });
    observer.observe(article, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [body]);

  // 分块还在追加时跳标题：等全部块显示完再定位，否则会停在文档还没长出来的半路上。
  useEffect(() => {
    if (!complete) return;
    if (progressive) onRevealCompleteRef.current?.();
    const pending = pendingHeadingRef.current;
    if (pending === null) return;
    pendingHeadingRef.current = null;
    scrollHeadingIntoView(articleRef.current, pending);
  }, [complete, progressive]);

  const scrollToHeading = (index: number) => {
    if (complete) scrollHeadingIntoView(articleRef.current, index);
    else pendingHeadingRef.current = index;
  };
  const baseHeadingLevel = Math.min(...headings.map((heading) => heading.level));

  return (
    // size 容器让大纲按预览区可见高度（100cqh）限高；按 100vh 算会把标题栏、终端等
    // 外部高度也算进去，sticky 大纲底部会超出可视区，最后几项永远滚不到。
    <div className="relative h-full">
      <div ref={scrollRef} className="sd-pane-scroll h-full overflow-auto [container-type:size]">
        <div
          className={`mx-auto grid w-full grid-cols-1 px-6 py-5 ${
            headings.length > 0
              ? "max-w-[1140px] @3xl:grid-cols-[200px_minmax(0,900px)] @3xl:gap-8"
              : "max-w-[900px]"
          }`}
        >
          {headings.length > 0 && (
            <nav
              aria-label="Markdown headings"
              className="sticky top-5 hidden max-h-[calc(100cqh-2.5rem)] min-h-0 self-start flex-col rounded-lg border border-line bg-surface-elevated/60 p-3 @3xl:flex"
            >
              <div className="mb-2 flex shrink-0 items-center gap-2 border-b border-line px-2 pb-2 text-caption font-medium text-fg">
                <ListTree size={15} aria-hidden="true" />
                <span>{t("preview.contents")}</span>
              </div>
              <ol className="min-h-0 space-y-1 overflow-y-auto">
                {headings.map((heading, index) => (
                  <li key={heading.id}>
                    <button
                      type="button"
                      title={heading.text}
                      onClick={() => scrollToHeading(index)}
                      className="block w-full truncate rounded px-2 py-1 text-left text-caption text-fg-secondary hover:bg-surface-hover hover:text-fg"
                      style={{ paddingLeft: `${(heading.level - baseHeadingLevel) * 10 + 8}px` }}
                    >
                      {heading.text}
                    </button>
                  </li>
                ))}
              </ol>
            </nav>
          )}

          <article
            ref={articleRef}
            className="sd-prose leading-relaxed text-fg mx-auto w-full min-w-0 max-w-[900px]"
          >
            <MarkdownErrorBoundary fallback={<pre className="whitespace-pre-wrap">{body}</pre>}>
              {progressive ? (
                <div ref={blocksRef} className="sd-md-blocks">
                  {chunks.slice(0, shown).map((chunk, index) => (
                    <MarkdownChunk key={index} content={chunk} />
                  ))}
                </div>
              ) : (
                <MarkdownChunk content={body} />
              )}
            </MarkdownErrorBoundary>
          </article>
        </div>
      </div>
      <MarkdownAnnotationLayer
        articleRef={articleRef}
        scrollRef={scrollRef}
        annotations={annotations}
        onChange={onAnnotationsChange}
        filePath={path ?? ""}
        source={body}
        content={content}
        dirty={dirty}
        revealing={!complete}
      />
    </div>
  );
}
