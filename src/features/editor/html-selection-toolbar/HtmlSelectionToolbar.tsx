import { useCallback, useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { OverlayPortal, useOverlayBrowserAvoidance } from "../../../shared/ui/overlay";
import { POPOVER_Z_INDEX } from "../../../shared/ui/modalConstants";
import type { ComposerContent } from "../../chat/composerContent";
import { ComposerTargetChoices } from "../../chat/ComposerTargetChoices";
import { useCopyToComposer } from "../../chat/composerTargets";
import { SELECTION_BAR_CLASS } from "../../side-ask/SelectionBarParts";
import type { SourceContext } from "../html-annotations/sourceLines";
import { COPIED_FEEDBACK_MS } from "../markdown-annotations/constants";
import {
  placeSelectionBar,
  selectionBarBounds,
  useHeldSelection,
  useSelectionBarWidth,
} from "../selection-toolbar";
import { HTML_SELECTION_TEST_ID } from "./constants";
import type { HtmlSelectionSnapshot } from "./frameSelection";
import { htmlSelectionToChatContent } from "./htmlSelectionChat";
import { HtmlSelectionActions } from "./HtmlSelectionActions";

export interface HtmlSelectionToolbarProps extends SourceContext {
  /** 当前选区；选区变了换新对象，没有时为 null。 */
  selection: HtmlSelectionSnapshot | null;
  /** 被预览的文件路径（云端预览等没有本地文件时为空串）。 */
  path: string;
  /** 预览区域：浮条水平夹在它里面。 */
  containerRef: RefObject<HTMLElement | null>;
  /** 「进行注释 / 注释并新建对话」：交给注释层打开评论框。 */
  onComment: (snapshot: HtmlSelectionSnapshot, newChat: boolean) => void;
}

/** 按钮以外的地方按下不抢焦点。 */
function keepFocus(event: MouseEvent) {
  if (!(event.target as HTMLElement).closest("button")) event.preventDefault();
}

/**
 * HTML 渲染预览的选区浮条：外观、摆放、收起规则与 Office / Markdown 浮条一致（复用同一套零件）。
 * 「引用到对话」有多个对话分屏时先选分屏；选分屏期间浮条冻结，不跟着选区收起。
 */
export function HtmlSelectionToolbar({
  selection,
  path,
  containerRef,
  onComment,
  getSource,
  dirty,
}: HtmlSelectionToolbarProps) {
  const { t } = useTranslation("editor");
  const barRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  const contentRef = useRef<ComposerContent>("");
  const finishRef = useRef<() => void>(() => undefined);
  const composer = useCopyToComposer(
    useCallback(() => contentRef.current, []),
    useCallback(() => finishRef.current(), []),
  );
  const { cancel: cancelChoice } = composer;
  const { held, hide } = useHeldSelection(selection, composer.choosing, barRef);
  const { width, height, barRefCallback } = useSelectionBarWidth(
    barRef,
    `${held !== null}:${composer.choosing}:${copied}`,
  );

  const close = useCallback(() => {
    setCopied(false);
    cancelChoice();
    hide();
  }, [cancelChoice, hide]);
  finishRef.current = close;
  useEffect(() => {
    if (!held) setCopied(false);
  }, [held]);
  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  useOverlayBrowserAvoidance(Boolean(held), { overlayRef: barRef });
  if (!held) return null;
  const place = placeSelectionBar(held.rect, {
    width,
    height,
    bounds: selectionBarBounds(containerRef.current),
  });

  const onCopy = () => {
    void navigator.clipboard.writeText(held.text);
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(close, COPIED_FEEDBACK_MS);
  };
  const onQuote = async () => {
    contentRef.current = await htmlSelectionToChatContent(held, path, { getSource, dirty });
    composer.start();
  };
  const comment = (newChat: boolean) => {
    close();
    onComment(held, newChat);
  };

  return (
    <OverlayPortal>
      <div
        ref={barRefCallback}
        role="toolbar"
        aria-label={t("htmlAnnotate.selection.label")}
        data-window-control="true"
        data-testid={HTML_SELECTION_TEST_ID.BAR}
        onMouseDown={keepFocus}
        className={SELECTION_BAR_CLASS}
        style={{ top: place.top, left: place.left, zIndex: POPOVER_Z_INDEX }}
      >
        {composer.choosing ? (
          <ComposerTargetChoices
            layout="row"
            targets={composer.targets}
            onPick={composer.pick}
            onCancel={close}
          />
        ) : (
          <HtmlSelectionActions
            copied={copied}
            canReferToChat={composer.targets.length > 0}
            onCopy={onCopy}
            onQuote={() => void onQuote()}
            onComment={comment}
          />
        )}
      </div>
    </OverlayPortal>
  );
}
