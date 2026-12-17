/**
 * 文本知识库的分块编辑器：用户看到的是排好版的标题、段落、列表和代码，
 * 不出现任何 Markdown 符号；写回时由分块模型生成 Markdown（方案 3.2 子集）。
 *
 * `resetKey` 变化时按 `initialMarkdown` 重新载入（切换文档、采用对方版本）；
 * 载入本身不触发 `onChange`，因此「打开 → 不修改」不会产生保存。
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { NamePromptModal } from "../../../../components/Layout/projectFiles/NamePromptModal";
import type { BlockDocument, BlockStyle } from "./blockTypes";
import {
  insertParagraphAfter,
  isLockedBlock,
  mergeWithPrevious,
  setBlockStyle,
  shiftListIndent,
  splitBlock,
  updateBlockText,
  updateCodeLang,
} from "./blockOps";
import { BlockHistory } from "./blockHistory";
import { BlockToolbar } from "./BlockToolbar";
import { restoreSelection, saveSelection, wrapSelection } from "./caret";
import { EditorBlock } from "./EditorBlock";
import type { FocusRequest, InlineEditableHandlers } from "./InlineEditable";
import { LINK_HREF_ATTR } from "./inlineDom";
import { computeListLayout } from "./listLayout";
import { parseMarkdownBlocks, serializeMarkdownBlocks } from "./markdownBlocks";
import { pasteMarkdownBlocks } from "./pasteBlocks";
import { LINK_PLACEHOLDER } from "./editorUiConstants";

export interface BlockEditorProps {
  initialMarkdown: string;
  resetKey: string | number;
  onChange: (markdown: string) => void;
}

const NO_POSITION = { depth: 0, number: 0 };

function loadDocument(markdown: string): BlockDocument {
  const doc = parseMarkdownBlocks(markdown);
  return doc.blocks.length > 0 ? doc : insertParagraphAfter(doc, null).doc;
}

export function BlockEditor({ initialMarkdown, resetKey, onChange }: BlockEditorProps) {
  const { t } = useTranslation("kb");
  const [doc, setDoc] = useState(() => loadDocument(initialMarkdown));
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [linkPrompt, setLinkPrompt] = useState<{ range: Range | null } | null>(null);
  const docRef = useRef(doc);
  const historyRef = useRef(new BlockHistory());
  const elementsRef = useRef(new Map<string, HTMLElement>());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const loadedKey = useRef(resetKey);

  useLayoutEffect(() => {
    if (loadedKey.current === resetKey) return;
    loadedKey.current = resetKey;
    const next = loadDocument(initialMarkdown);
    docRef.current = next;
    historyRef.current.clear();
    setDoc(next);
    setFocusedId(null);
  }, [resetKey, initialMarkdown]);

  const focus = useCallback((id: string, at: FocusRequest["at"]) => {
    setFocusRequest({ id, at, nonce: Date.now() });
  }, []);

  /** 统一入口：记录撤销、更新状态、通知外部。`group` 相同的连续变更合并为一步。 */
  const apply = useCallback((next: BlockDocument, group: string | null) => {
    if (next === docRef.current) return;
    historyRef.current.record(docRef.current, group);
    docRef.current = next;
    setDoc(next);
    onChangeRef.current(serializeMarkdownBlocks(next));
  }, []);

  const replaceAll = useCallback((next: BlockDocument | null) => {
    if (!next) return;
    docRef.current = next;
    setDoc(next);
    onChangeRef.current(serializeMarkdownBlocks(next));
  }, []);

  const handlers = useMemo<
    InlineEditableHandlers & { onLangChange: (id: string, lang: string) => void }
  >(
    () => ({
      onFocus: (id) => {
        setFocusedId(id);
        historyRef.current.breakGroup();
      },
      onText: (id, text) => apply(updateBlockText(docRef.current, id, text), `text:${id}`),
      onLangChange: (id, lang) => apply(updateCodeLang(docRef.current, id, lang), `lang:${id}`),
      onSplit: (id, before, after) => {
        const result = splitBlock(docRef.current, id, before, after);
        apply(result.doc, null);
        focus(result.focusId, "start");
      },
      onMergePrevious: (id) => {
        const result = mergeWithPrevious(docRef.current, id);
        if (!result) return;
        apply(result.doc, null);
        focus(result.focusId, "end");
      },
      onIndent: (id, direction) => apply(shiftListIndent(docRef.current, id, direction), null),
      onNavigate: (id, direction) => {
        const blocks = docRef.current.blocks;
        const step = (from: number) => from + direction;
        for (
          let i = step(blocks.findIndex((b) => b.id === id));
          i >= 0 && i < blocks.length;
          i = step(i)
        ) {
          if (!isLockedBlock(blocks[i])) {
            focus(blocks[i].id, direction === 1 ? "start" : "end");
            return;
          }
        }
      },
      onPasteBlocks: (id, before, after, text) => {
        const result = pasteMarkdownBlocks(docRef.current, id, before, after, text);
        apply(result.doc, null);
        focus(result.focusId, "end");
      },
      registerElement: (id, el) => {
        if (el) elementsRef.current.set(id, el);
        else elementsRef.current.delete(id);
      },
    }),
    [apply, focus],
  );

  const focusedBlock = doc.blocks.find((block) => block.id === focusedId) ?? null;
  const focusedElement = () => (focusedId ? (elementsRef.current.get(focusedId) ?? null) : null);

  const wrapFocused = (wrapper: HTMLElement, range: Range | null, fallback = "") => {
    const el = focusedElement();
    if (!el) return;
    if (range) restoreSelection(el, range);
    // 让 InlineEditable 照常经 input 事件把 DOM 转回 Markdown。
    if (wrapSelection(el, wrapper, fallback))
      el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const onStyle = (style: BlockStyle) => {
    if (!focusedId) return;
    apply(setBlockStyle(docRef.current, focusedId, style), null);
    focus(focusedId, "end");
  };

  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = event.key.toLowerCase();
    if (!(event.ctrlKey || event.metaKey) || (key !== "z" && key !== "y")) return;
    // 浏览器自带的撤销只认识单个 contentEditable，会和分块模型脱节，统一由这里接管。
    event.preventDefault();
    const history = historyRef.current;
    const redo = key === "y" || event.shiftKey;
    replaceAll(redo ? history.redo(docRef.current) : history.undo(docRef.current));
  };

  const appendParagraph = () => {
    const last = docRef.current.blocks.at(-1);
    if (last && !isLockedBlock(last) && last.kind !== "code") {
      focus(last.id, "end");
      return;
    }
    const result = insertParagraphAfter(docRef.current, null);
    apply(result.doc, null);
    focus(result.focusId, "start");
  };

  const listLayout = useMemo(() => computeListLayout(doc.blocks), [doc.blocks]);

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDownCapture={onKeyDownCapture}>
      <BlockToolbar
        focused={focusedBlock}
        onStyle={onStyle}
        onBold={() => document.execCommand("bold")}
        onItalic={() => document.execCommand("italic")}
        onInlineCode={() => wrapFocused(document.createElement("code"), null)}
        onLink={() => {
          const el = focusedElement();
          setLinkPrompt({ range: el ? saveSelection(el) : null });
        }}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-4" data-testid="kb-block-editor">
        {doc.blocks.map((block) => {
          const position = listLayout.get(block.id) ?? NO_POSITION;
          return (
            <EditorBlock
              key={block.id}
              {...handlers}
              block={block}
              listDepth={position.depth}
              listNumber={position.number}
              focusRequest={focusRequest}
            />
          );
        })}
        <div
          className="h-16 cursor-text"
          aria-hidden="true"
          onMouseDown={(event) => {
            event.preventDefault();
            appendParagraph();
          }}
        />
      </div>
      {linkPrompt ? (
        <NamePromptModal
          title={t("text.editor.linkTitle")}
          placeholder={LINK_PLACEHOLDER}
          initial=""
          onCancel={() => setLinkPrompt(null)}
          onConfirm={(url) => {
            const anchor = document.createElement("a");
            anchor.setAttribute(LINK_HREF_ATTR, url);
            const range = linkPrompt.range;
            setLinkPrompt(null);
            wrapFocused(anchor, range, url);
          }}
        />
      ) : null}
    </div>
  );
}
