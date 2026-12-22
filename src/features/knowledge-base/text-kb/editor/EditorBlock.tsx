/** 编辑器里的一块：按块类型选择呈现方式；只读块用和阅读视图相同的渲染。 */
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { LockKeyhole } from "../../../../shared/ui/icons";
import { XMarkdown } from "@ant-design/x-markdown";
import {
  MarkdownErrorBoundary,
  markdownComponents,
  markdownDomPurifyConfig,
} from "../../../../components/Chat/markdownConfig";
import type { CodeBlock, DocBlock } from "./blockTypes";
import { isLockedBlock } from "./blockOps";
import { InlineEditable, type FocusRequest, type InlineEditableHandlers } from "./InlineEditable";
import { BULLET_GLYPH, LIST_INDENT_PX, LOCKED_ICON_SIZE } from "./editorUiConstants";
import { localizeModKeyText } from "../../../../i18n/modKey";

export interface EditorBlockProps extends InlineEditableHandlers {
  block: DocBlock;
  /** 有序列表项的显示序号（同一层连续项从 1 开始）。 */
  listNumber: number;
  /** 列表嵌套层级，用于缩进显示。 */
  listDepth: number;
  focusRequest: FocusRequest | null;
  onLangChange: (id: string, lang: string) => void;
}

const HEADING_CLASS: Record<number, string> = {
  3: "text-title font-semibold mt-6 mb-2",
  4: "text-subtitle font-semibold mt-5 mb-1.5",
  5: "text-body font-semibold mt-4 mb-1",
  6: "text-body font-medium text-fg-secondary mt-3 mb-1",
};
/** 显式列出 key：动态拼接会让 i18n 键检查看不到它们。 */
const HEADING_PLACEHOLDER_KEY = {
  3: "text.editor.placeholder.h3",
  4: "text.editor.placeholder.h4",
  5: "text.editor.placeholder.h5",
  6: "text.editor.placeholder.h6",
} as const;
const PARAGRAPH_CLASS = "text-body leading-relaxed my-1.5";
const LIST_TEXT_CLASS = "min-w-0 flex-1 text-body leading-relaxed";

function LockedBlock({ block }: { block: DocBlock }) {
  const { t } = useTranslation("kb");
  return (
    <div
      className="group relative my-1.5 rounded-md border border-dashed border-line px-3 py-1"
      title={t("text.editor.lockedHint")}
      data-block-id={block.id}
    >
      <LockKeyhole
        size={LOCKED_ICON_SIZE}
        aria-label={t("text.editor.lockedHint")}
        className="absolute right-2 top-2 text-fg-subtle opacity-0 group-hover:opacity-100"
      />
      <div className="sd-prose pointer-events-none select-none text-fg-secondary">
        <MarkdownErrorBoundary fallback={<pre className="whitespace-pre-wrap">{block.source}</pre>}>
          <XMarkdown
            content={block.source}
            components={markdownComponents}
            dompurifyConfig={markdownDomPurifyConfig}
          />
        </MarkdownErrorBoundary>
      </div>
    </div>
  );
}

function CodeEditor({ block, ...h }: { block: CodeBlock } & Omit<EditorBlockProps, "block">) {
  const { t } = useTranslation("kb");
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [block.code]);
  useLayoutEffect(() => {
    if (h.focusRequest?.id !== block.id || !ref.current) return;
    ref.current.focus();
    const at = h.focusRequest.at === "start" ? 0 : ref.current.value.length;
    ref.current.setSelectionRange(at, at);
  }, [h.focusRequest, block.id]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const el = event.currentTarget;
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    const atEnd = el.selectionStart === el.value.length;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      h.onSplit(block.id, el.value, "");
    } else if (event.key === "Backspace" && el.value === "") {
      event.preventDefault();
      h.onMergePrevious(block.id);
    } else if (event.key === "ArrowUp" && atStart) {
      event.preventDefault();
      h.onNavigate(block.id, -1);
    } else if (event.key === "ArrowDown" && atEnd) {
      event.preventDefault();
      h.onNavigate(block.id, 1);
    }
  };

  return (
    <div className="my-2 rounded-md border border-line bg-surface-muted" data-block-id={block.id}>
      <input
        value={block.lang}
        onChange={(event) => h.onLangChange(block.id, event.target.value)}
        onFocus={() => h.onFocus(block.id)}
        placeholder={t("text.editor.codeLanguage")}
        aria-label={t("text.editor.codeLanguage")}
        className="w-full border-b border-line bg-transparent px-3 py-1 text-caption text-fg-muted outline-none"
      />
      <textarea
        ref={(el) => {
          ref.current = el;
          h.registerElement(block.id, el);
        }}
        value={block.code}
        spellCheck={false}
        onChange={(event) => h.onText(block.id, event.target.value)}
        onFocus={() => h.onFocus(block.id)}
        onKeyDown={onKeyDown}
        aria-label={t("text.editor.codeBlock")}
        title={localizeModKeyText(t("text.editor.codeExitHint"))}
        className="block w-full resize-none overflow-hidden bg-transparent px-3 py-2 font-mono text-caption text-fg outline-none"
      />
    </div>
  );
}

export function EditorBlock(props: EditorBlockProps) {
  const { t } = useTranslation("kb");
  const { block, listNumber, listDepth, focusRequest, onLangChange: _lang, ...handlers } = props;
  if (block.kind === "raw" || isLockedBlock(block)) return <LockedBlock block={block} />;
  if (block.kind === "code") return <CodeEditor {...props} block={block} />;
  const common = { ...handlers, id: block.id, text: block.text, focusRequest };
  if (block.kind === "heading") {
    const tag = `h${block.level}` as "h3" | "h4" | "h5" | "h6";
    return (
      <InlineEditable
        {...common}
        tag={tag}
        className={HEADING_CLASS[block.level]}
        placeholder={t(
          HEADING_PLACEHOLDER_KEY[block.level as keyof typeof HEADING_PLACEHOLDER_KEY],
        )}
      />
    );
  }
  if (block.kind === "list") {
    return (
      <div
        className="my-0.5 flex items-baseline gap-2"
        style={{ paddingLeft: listDepth * LIST_INDENT_PX }}
      >
        <span
          aria-hidden="true"
          className="w-5 shrink-0 select-none text-right text-body text-fg-muted"
        >
          {block.ordered ? `${listNumber}.` : BULLET_GLYPH}
        </span>
        <InlineEditable
          {...common}
          tag="div"
          className={LIST_TEXT_CLASS}
          placeholder={t("text.editor.placeholder.list")}
        />
      </div>
    );
  }
  return (
    <InlineEditable
      {...common}
      tag="p"
      className={PARAGRAPH_CLASS}
      placeholder={t("text.editor.placeholder.paragraph")}
    />
  );
}
