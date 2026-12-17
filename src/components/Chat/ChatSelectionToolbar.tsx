import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";
import { resolveOverlayPanel } from "../../shared/ui/overlay/panelBoundary";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Check, Copy, Inbox, TextCursorInput } from "../../shared/ui/icons";
import { threadIdOfNode } from "../../features/chat/composerInsert";
import { ComposerTargetChoices } from "../../features/chat/ComposerTargetChoices";
import { useCopyToComposer } from "../../features/chat/composerTargets";
import {
  placeSelectionBar,
  selectionBarBounds,
} from "../../features/editor/selection-toolbar/selectionBarPlacement";
import type { SelectionRect } from "../../features/editor/selection-toolbar/selectionToolbarTypes";
import { useSelectionBarWidth } from "../../features/editor/selection-toolbar/useSelectionBarWidth";
import { draftFromSelection } from "../../features/issues/issueDraft";
import { useIssueDraftRequestStore } from "../../features/issues/issueDraftRequestStore";
import { captureExcerpt } from "../../features/side-ask/captureExcerpt";
import { askInSidePane, useCanSplitAside } from "../../features/side-ask/sideAsk";
import { UserQuestionIcon } from "../../features/side-ask/userQuestionIcon";
import { copyText } from "./messageText";

const COPIED_MS = 900;

interface SelectionBarState {
  text: string;
  threadId: string | null;
  /** 选区的视口坐标；横条位置在渲染时按量到的实际宽高再算。 */
  rect: SelectionRect;
}

function isEditableNode(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement;
  return Boolean(el?.closest("[contenteditable='true'], [contenteditable=''], input, textarea"));
}

/** 当前选区若落在 `root` 的消息区里，返回它的文字与位置；否则返回 null。 */
function readSelectionBar(root: HTMLElement): SelectionBarState | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const text = selection.toString();
  if (!text.trim()) return null;
  const { anchorNode, focusNode } = selection;
  if (!anchorNode || !root.contains(anchorNode) || !focusNode || !root.contains(focusNode)) {
    return null;
  }
  if (isEditableNode(anchorNode) || isEditableNode(focusNode)) return null;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  if (!rect.width && !rect.height) return null;
  const bounds = root.getBoundingClientRect();
  if (rect.bottom < bounds.top || rect.top > bounds.bottom) return null;
  return {
    text,
    threadId: threadIdOfNode(anchorNode),
    rect: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.left + rect.width },
  };
}

/**
 * 在消息区选中文字后，于选区下方浮出一条小横条：复制 / 复制到对话框，不用再右键。
 * 选区收起、按 Esc、点别处或打开右键菜单时自动消失；滚动时跟随选区。
 * 横条按内容撑开（w-max、文字不折行），按实际宽高整条夹在窗口里：贴右边时往左移，下方放不下翻到上方。
 */
export function ChatSelectionToolbar({ rootRef }: { rootRef: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation("chat");
  const [bar, setBar] = useState<SelectionBarState | null>(null);
  const [copied, setCopied] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const canSplitAside = useCanSplitAside();
  const barTextRef = useRef("");
  barTextRef.current = bar?.text ?? "";

  const hide = useCallback(() => {
    setBar(null);
    setCopied(false);
  }, []);
  const getBarText = useCallback(() => barTextRef.current, []);
  const composer = useCopyToComposer(getBarText, hide);
  const { cancel: cancelChoosing } = composer;
  const {
    width: barWidth,
    height: barHeight,
    barRefCallback,
  } = useSelectionBarWidth(
    barRef,
    `${bar !== null}:${composer.choosing}:${copied}:${bar?.threadId ?? ""}`,
  );
  useEffect(() => {
    if (!bar) cancelChoosing();
  }, [bar, cancelChoosing]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let timer: number | null = null;
    // 等浏览器把双击选词 / 拖选落定再读选区。
    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        setCopied(false);
        setBar(readSelectionBar(root));
      }, 0);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (barRef.current?.contains(event.target as Node)) return;
      if (event.button === 0) schedule();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
      else if (event.shiftKey || event.key === "Shift") schedule();
    };
    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) hide();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) hide();
    };
    // 流式输出会持续贴底滚动，滚动时跟着选区挪位置而不是直接消失。
    let frame: number | null = null;
    const onScroll = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        setBar((prev) => (prev ? readSelectionBar(root) : prev));
      });
    };
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("contextmenu", hide, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      if (frame !== null) window.cancelAnimationFrame(frame);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("contextmenu", hide, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, [hide, rootRef]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  useOverlayBrowserAvoidance(Boolean(bar), { overlayRef: barRef });
  if (!bar) return null;
  const place = placeSelectionBar(bar.rect, {
    width: barWidth,
    height: barHeight,
    // 左右夹在对话列里：选区贴列边时浮条不伸进旁边的编辑器 / 浏览器。
    bounds: selectionBarBounds(resolveOverlayPanel(rootRef.current)),
  });

  // 菜单 / 工具条关闭时 WebView 可能已不认为文档有焦点，裸 writeText 会被静默拒绝，
  // 用户粘贴时拿到的还是旧剪贴板；走带 execCommand 兜底的 copyText，失败就不显示「已复制」。
  const copy = async () => {
    if (!(await copyText(bar.text))) return;
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(hide, COPIED_MS);
  };

  const askAside = () => {
    const excerpt = captureExcerpt();
    const source = bar.threadId;
    hide();
    // 以选区所在的分屏为基准，而不是当前聚焦的分屏。
    if (excerpt) askInSidePane(excerpt, { threadId: source });
  };

  // 选中文字建任务：带着草稿切到任务页，由本人在新建对话框里确认。
  const createIssue = () => {
    const draft = draftFromSelection(bar.text, bar.threadId);
    hide();
    useIssueDraftRequestStore.getState().request(draft);
  };

  const itemClass =
    "flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 font-medium text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg";

  return createPortal(
    <div
      ref={barRefCallback}
      role="toolbar"
      aria-label={t("selection.toolbar")}
      data-testid="chat-selection-toolbar"
      // 按下横条不能抢走焦点 / 清掉选区。
      onMouseDown={(event) => event.preventDefault()}
      className="sd-selectionBar fixed z-[10000] flex w-max -translate-x-1/2 items-center gap-1 rounded-xl border border-line bg-surface p-1 text-body shadow-lg"
      style={{ top: place.top, left: place.left }}
    >
      {composer.choosing ? (
        <ComposerTargetChoices
          layout="row"
          targets={composer.targets}
          sourceThreadId={bar.threadId}
          onPick={composer.pick}
          onCancel={composer.cancel}
        />
      ) : (
        <>
          <button type="button" className={itemClass} onClick={() => void copy()}>
            {copied ? <Check size={16} className="text-success" /> : <Copy size={16} />}
            {copied ? t("selection.copied") : t("selection.copy")}
          </button>
          {bar.threadId && composer.targets.length > 0 && (
            <>
              <span aria-hidden="true" className="h-5 w-px bg-line" />
              <button type="button" className={itemClass} onClick={() => composer.start()}>
                <TextCursorInput size={16} />
                {t("selection.copyToComposer")}
              </button>
            </>
          )}
          {bar.threadId && <span aria-hidden="true" className="h-5 w-px bg-line" />}
          {bar.threadId && (
            <button
              type="button"
              className={itemClass}
              onClick={askAside}
              title={canSplitAside ? undefined : t("composerTarget.askAsideTab")}
              data-testid="chat-selection-ask-aside"
            >
              <UserQuestionIcon size={16} />
              {t("selection.askAside")}
            </button>
          )}
          <span aria-hidden="true" className="h-5 w-px bg-line" />
          <button
            type="button"
            className={itemClass}
            onClick={createIssue}
            data-testid="chat-selection-create-issue"
          >
            <Inbox size={16} />
            {t("selection.createIssue")}
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}
