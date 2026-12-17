import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { PointerAnchor } from "../../../shared/ui/overlay";
import type { TextAnchor } from "./annotationAnchor";
import {
  annotationsToChatContent,
  annotationsToChatText,
  selectionToChatText,
} from "./annotationChat";
import { createAnnotationId, type MarkdownAnnotation } from "./annotationFormat";
import { buildAnnotationReference, type LineSpan } from "./annotationReference";
import { useAnnotationSendStore } from "./annotationSendStore";
import { AnnotationSendBar } from "./AnnotationSendBar";
import { AnnotationEditor } from "./AnnotationEditor";
import { AnnotationHoverCard } from "./AnnotationHoverCard";
import { AnnotationPanel } from "./AnnotationPanel";
import { AnnotationSelectionBar } from "./AnnotationSelectionBar";
import {
  DEFAULT_ANNOTATION_COLOR,
  FOLLOW_UP_ID_PREFIX,
  SCROLL_SETTLE_MS,
  type AnnotationColor,
} from "./constants";
import { markdownSourceReference } from "./sourceReference";
import { useAnnotationRanges } from "./useAnnotationRanges";
import "./annotations.css";

export interface MarkdownAnnotationLayerProps {
  articleRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  annotations: readonly MarkdownAnnotation[];
  /** 不传时只读：能看高亮和备注，不能新增 / 修改 / 删除。 */
  onChange?: (next: MarkdownAnnotation[]) => void;
  /** 复制到对话时写进引用头的文件路径，Agent 可据此读取原文件。 */
  filePath: string;
  /** 去掉备注块后的 Markdown 源码，用来把选区对回文件行号。 */
  source: string;
  /** 完整文件内容（含备注块），发给 Agent 的行号按它算。 */
  content: string;
  /** 文件有未保存的修改：Agent 读的是磁盘上的文件，行号会对不上，此时不让发。 */
  dirty?: boolean;
  /** 大文档还在分块追加：暂不解析锚点，全部显示完再一次性解析。 */
  revealing?: boolean;
}

interface EditingState {
  id: string;
  anchor: PointerAnchor;
}

interface HoverState {
  id: string;
  rect: DOMRect;
}

function anchorBelow(rect: DOMRect): PointerAnchor {
  return { x: rect.left + rect.width / 2, y: rect.bottom };
}

/** 预览正文上的高亮备注层：选区浮条、悬停气泡、编辑弹层和右下角备注列表。 */
export function MarkdownAnnotationLayer({
  articleRef,
  scrollRef,
  annotations,
  onChange,
  filePath,
  source,
  content,
  dirty = false,
  revealing = false,
}: MarkdownAnnotationLayerProps) {
  const { t } = useTranslation("editor");
  const editable = Boolean(onChange);
  const picking = useAnnotationSendStore((s) => s.scope === "pick") && editable;
  const [picked, setPicked] = useState<string[]>([]);
  const pickedSet = useMemo(() => new Set(picked), [picked]);
  const { ranges, locate, hitTest } = useAnnotationRanges(
    articleRef,
    scrollRef,
    annotations,
    pickedSet,
    revealing,
  );
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  const byId = useMemo(
    () => new Map(annotations.map((annotation) => [annotation.id, annotation])),
    [annotations],
  );
  const anchoredIds = useMemo(() => new Set(ranges.keys()), [ranges]);

  // 已删除的标注从选中里去掉；离开挑选模式时清空。
  useEffect(() => {
    setPicked((current) => {
      const next = picking ? current.filter((id) => byId.has(id)) : [];
      return next.length === current.length ? current : next;
    });
  }, [byId, picking]);
  useEffect(() => {
    if (!picking) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPicked([]);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [picking]);

  useEffect(() => {
    const article = articleRef.current;
    const scroller = scrollRef.current;
    if (!article) return;
    let frame: number | null = null;
    const onPointerMove = (event: PointerEvent) => {
      if (frame !== null) return;
      const { clientX, clientY } = event;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const id = hitTest(clientX, clientY);
        const range = id ? ranges.get(id) : undefined;
        setHover(id && range ? { id, rect: range.getBoundingClientRect() } : null);
      });
    };
    const clearHover = () => setHover(null);
    const onClick = (event: MouseEvent) => {
      if (!window.getSelection()?.isCollapsed) return;
      if ((event.target as Element | null)?.closest("a")) return;
      const id = hitTest(event.clientX, event.clientY);
      const range = id ? ranges.get(id) : undefined;
      if (!id || !range) return;
      setHover(null);
      if (picking) {
        setPicked((current) =>
          current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
        );
        return;
      }
      setEditing({ id, anchor: anchorBelow(range.getBoundingClientRect()) });
    };
    article.addEventListener("pointermove", onPointerMove);
    article.addEventListener("pointerleave", clearHover);
    article.addEventListener("click", onClick);
    scroller?.addEventListener("scroll", clearHover, { passive: true });
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      article.removeEventListener("pointermove", onPointerMove);
      article.removeEventListener("pointerleave", clearHover);
      article.removeEventListener("click", onClick);
      scroller?.removeEventListener("scroll", clearHover);
    };
  }, [articleRef, hitTest, picking, ranges, scrollRef]);

  const create = (anchor: TextAnchor, color: AnnotationColor, editAt: PointerAnchor | null) => {
    if (!onChange) return;
    const annotation: MarkdownAnnotation = {
      id: createAnnotationId(),
      color,
      ...anchor,
      note: "",
      createdAt: new Date().toISOString(),
      replies: [],
    };
    onChange([...annotations, annotation]);
    if (editAt) setEditing({ id: annotation.id, anchor: editAt });
  };
  const update = (id: string, patch: Partial<MarkdownAnnotation>) =>
    onChange?.(annotations.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  const remove = (id: string) => {
    onChange?.(annotations.filter((item) => item.id !== id));
    setEditing(null);
  };
  const followUp = (id: string, text: string) => {
    const annotation = byId.get(id);
    if (!annotation) return;
    const reply = {
      id: createAnnotationId(FOLLOW_UP_ID_PREFIX),
      role: "user" as const,
      text,
      createdAt: new Date().toISOString(),
    };
    update(id, { replies: [...annotation.replies, reply] });
  };
  const annotationToChatText = useCallback(
    (annotation: MarkdownAnnotation) => annotationsToChatText(filePath, [annotation], t),
    [filePath, t],
  );
  const idsToChatText = useCallback(
    (ids: readonly string[]) => {
      const picked = ids.map((id) => byId.get(id)).filter((item) => item !== undefined);
      return picked.length > 0 ? annotationsToChatText(filePath, picked, t) : "";
    },
    [byId, filePath, t],
  );
  const referenceFor = useCallback(
    (range: Range, text: string) => {
      const article = articleRef.current;
      return article ? markdownSourceReference(article, range, text, source, filePath) : null;
    },
    [articleRef, filePath, source],
  );
  const withRefs = useCallback(
    (picked: readonly MarkdownAnnotation[]) =>
      picked.map((annotation) => {
        const range = ranges.get(annotation.id);
        return { annotation, ref: range ? referenceFor(range, range.toString()) : null };
      }),
    [ranges, referenceFor],
  );
  const annotationToChatContent = useCallback(
    (annotation: MarkdownAnnotation) =>
      annotationsToChatContent(filePath, withRefs([annotation]), t),
    [filePath, t, withRefs],
  );
  const idsToChatContent = useCallback(
    (ids: readonly string[]) => {
      const picked = ids.map((id) => byId.get(id)).filter((item) => item !== undefined);
      return picked.length > 0 ? annotationsToChatContent(filePath, withRefs(picked), t) : "";
    },
    [byId, filePath, t, withRefs],
  );
  const toReference = useCallback(
    (ids: readonly string[]) => {
      const targets = new Map<string, LineSpan | null>();
      for (const id of ids) {
        const range = ranges.get(id);
        const ref = range ? referenceFor(range, range.toString()) : null;
        targets.set(id, ref ? [ref.startLine, ref.endLine] : null);
      }
      return buildAnnotationReference(content, filePath, ids, targets);
    },
    [content, filePath, ranges, referenceFor],
  );
  const startEdit = (id: string) => {
    if (!locate(id)) return;
    const range = ranges.get(id);
    // 等平滑滚动把原文带进可视区，再把弹层挂到它下方。
    window.setTimeout(() => {
      if (range) setEditing({ id, anchor: anchorBelow(range.getBoundingClientRect()) });
    }, SCROLL_SETTLE_MS);
  };

  const editingAnnotation = editing ? byId.get(editing.id) : undefined;
  const hoverAnnotation = hover && !editing ? byId.get(hover.id) : undefined;

  return (
    <>
      <AnnotationSelectionBar
        articleRef={articleRef}
        referenceFor={referenceFor}
        toChatText={(text) => selectionToChatText(filePath, text, t)}
        onHighlight={editable ? (anchor, color) => create(anchor, color, null) : undefined}
        onAddNote={
          editable ? (anchor, point) => create(anchor, DEFAULT_ANNOTATION_COLOR, point) : undefined
        }
      />
      {hover && hoverAnnotation && (
        <AnnotationHoverCard
          annotation={hoverAnnotation}
          rect={hover.rect}
          hint={t(editable ? "annotations.clickToEdit" : "annotations.clickToView")}
        />
      )}
      {editing && editingAnnotation && (
        <AnnotationEditor
          key={editing.id}
          annotation={editingAnnotation}
          anchor={editing.anchor}
          editable={editable}
          toChatText={annotationToChatText}
          toChatContent={annotationToChatContent}
          onSave={(patch) => update(editing.id, patch)}
          onFollowUp={(text) => followUp(editing.id, text)}
          onDelete={() => remove(editing.id)}
          onClose={() => setEditing(null)}
        />
      )}
      {(editable || annotations.length > 0) && (
        <AnnotationPanel
          annotations={annotations}
          anchoredIds={anchoredIds}
          editable={editable}
          toChatText={idsToChatText}
          toChatContent={idsToChatContent}
          onLocate={locate}
          onEdit={startEdit}
          onDelete={remove}
        />
      )}
      {editable && filePath && annotations.length > 0 && (
        <AnnotationSendBar
          annotations={annotations}
          picked={picked}
          onSent={() => setPicked([])}
          blockedReason={dirty ? t("annotations.send.unsaved") : null}
          toReference={toReference}
        />
      )}
    </>
  );
}
