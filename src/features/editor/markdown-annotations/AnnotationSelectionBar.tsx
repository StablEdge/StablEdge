import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useOverlayBrowserAvoidance } from "../../../shared/ui/overlay/browserAvoidance";
import { useTranslation } from "react-i18next";
import { Check, Copy, MessageSquarePlus, TextCursorInput } from "../../../shared/ui/icons";
import { OverlayPortal, type PointerAnchor } from "../../../shared/ui/overlay";
import { POPOVER_Z_INDEX } from "../../../shared/ui/modalConstants";
import type { ComposerContent } from "../../chat/composerContent";
import { ComposerTargetChoices } from "../../chat/ComposerTargetChoices";
import { useCopyToComposer } from "../../chat/composerTargets";
import { askContentInSidePane, useCanSplitAside } from "../../side-ask/sideAsk";
import { UserQuestionIcon } from "../../side-ask/userQuestionIcon";
import {
  SELECTION_BAR_CLASS,
  SelectionBarButton as BarButton,
  SelectionBarDivider as Divider,
} from "../../side-ask/SelectionBarParts";
import type { TextAnchor } from "./annotationAnchor";
import { ANNOTATION_COLORS, COPIED_FEEDBACK_MS, type AnnotationColor } from "./constants";
import { ColorSwatch } from "./ColorSwatch";
import { copyWithReference, writeReferenceToClipboard } from "./sourceReference";
import {
  clampSelectionBarCenter,
  scrollContainerOf,
  selectionBarBounds,
} from "../selection-toolbar/selectionBarPlacement";
import { useSelectionBarWidth } from "../selection-toolbar/useSelectionBarWidth";
import {
  articleSelection,
  isPreviewScroll,
  readBar,
  type BarState,
  type ReferenceFor,
} from "./selectionBarState";

interface AnnotationSelectionBarProps {
  articleRef: RefObject<HTMLElement | null>;
  /** 选中文字 → 源文件行范围引用；复制 / 写进对话时与编辑器复制一样落成引用块。 */
  referenceFor?: ReferenceFor;
  /** 对不上行号时的退路：选中文字 → 带出处的引用文字。 */
  toChatText: (text: string) => string;
  /** 不传时不显示高亮 / 备注（只读预览）。 */
  onHighlight?: (anchor: TextAnchor, color: AnnotationColor) => void;
  /** point 是浮条位置，编辑弹层挂在这里——新建备注的 Range 要等下一次渲染才解析出来。 */
  onAddNote?: (anchor: TextAnchor, point: PointerAnchor) => void;
}

/**
 * 在预览正文里选中文字后浮出：复制 / 复制到对话框 / 在旁边的对话框提问（多个对话分屏时先选分屏），
 * 可编辑文件还能选颜色高亮或写备注。交互与对话区的选区浮条保持一致。
 */
export function AnnotationSelectionBar({
  articleRef,
  referenceFor,
  toChatText,
  onHighlight,
  onAddNote,
}: AnnotationSelectionBarProps) {
  const { t } = useTranslation("editor");
  const [bar, setBar] = useState<BarState | null>(null);
  const [copied, setCopied] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const canSplitAside = useCanSplitAside();
  /** 正在让用户选在哪个分屏旁提问（有多个对话分屏时）。 */
  const [choosingAside, setChoosingAside] = useState(false);
  const chatContentRef = useRef<ComposerContent>("");
  chatContentRef.current = !bar
    ? ""
    : bar.ref
      ? [{ kind: "codeRef", ref: bar.ref }]
      : toChatText(bar.text);
  const referenceForRef = useRef(referenceFor);
  referenceForRef.current = referenceFor;
  const hide = useCallback(() => {
    setBar(null);
    setCopied(false);
    setChoosingAside(false);
  }, []);
  const clearSelection = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    hide();
  }, [hide]);
  const getChatContent = useCallback(() => chatContentRef.current, []);
  const composer = useCopyToComposer(getChatContent, clearSelection);
  const { cancel: cancelComposerChoice } = composer;
  const { width: barWidth, barRefCallback } = useSelectionBarWidth(
    barRef,
    `${bar !== null}:${composer.choosing || choosingAside}:${copied}`,
  );
  useEffect(() => {
    if (!bar) cancelComposerChoice();
  }, [bar, cancelComposerChoice]);

  useEffect(() => {
    let timer: number | null = null;
    // 等双击选词 / 拖选落定再读选区。
    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        const article = articleRef.current;
        setCopied(false);
        setBar(article ? readBar(article, referenceForRef.current) : null);
      }, 0);
    };
    // Ctrl+C 也和编辑器一样带上行范围引用，粘到输入框就是引用块。
    const onCopy = (event: ClipboardEvent) => {
      // 复制按钮（copyWithReference）已在捕获阶段写好，不覆盖。
      if (event.defaultPrevented) return;
      const article = articleRef.current;
      const picked = article ? articleSelection(article) : null;
      const ref = picked && referenceForRef.current?.(picked.range, picked.text);
      if (!picked || !ref || !event.clipboardData) return;
      event.preventDefault();
      writeReferenceToClipboard(event.clipboardData, picked.text, ref);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.button === 0 && !barRef.current?.contains(event.target as Node)) schedule();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) hide();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
      else if (event.shiftKey) schedule();
    };
    const onScroll = (event: Event) => {
      if (isPreviewScroll(event.target, articleRef.current)) hide();
    };
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("copy", onCopy);
    document.addEventListener("contextmenu", hide, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("contextmenu", hide, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, [articleRef, hide]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  useOverlayBrowserAvoidance(Boolean(bar), { overlayRef: barRef });
  if (!bar) return null;
  // 水平夹在预览的滚动容器（与窗口的交集）里：选区贴左右边时浮条不出界。
  const barLeft = clampSelectionBarCenter(
    bar.left,
    barWidth,
    selectionBarBounds(scrollContainerOf(articleRef.current)),
  );

  const finish = (action: () => void) => {
    action();
    window.getSelection()?.removeAllRanges();
    hide();
  };
  const copy = () => {
    copyWithReference(bar.text, bar.ref);
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(hide, COPIED_FEEDBACK_MS);
  };
  const hasTargets = composer.targets.length > 0;
  // 只有一个对话分屏时直接在它旁边开；多个时先问开在哪个分屏旁（分屏已满则开在它里面）。
  const askAside = () => {
    if (composer.targets.length > 1) setChoosingAside(true);
    else finish(() => askContentInSidePane(chatContentRef.current));
  };
  const askAsideIn = (threadId: string) =>
    finish(() =>
      askContentInSidePane(chatContentRef.current, {
        threadId,
        mode: canSplitAside ? "beside" : "into",
      }),
    );
  const choosing = composer.choosing || choosingAside;

  return (
    <OverlayPortal>
      <div
        ref={barRefCallback}
        role="toolbar"
        aria-label={t("annotations.toolbar")}
        data-window-control="true"
        data-testid="markdown-selection-toolbar"
        // 按下浮条不能清掉选区。
        onMouseDown={(event) => event.preventDefault()}
        className={SELECTION_BAR_CLASS}
        style={{ top: bar.top, left: barLeft, zIndex: POPOVER_Z_INDEX }}
      >
        {choosing ? (
          <ComposerTargetChoices
            layout="row"
            targets={composer.targets}
            prompt={
              choosingAside
                ? t(canSplitAside ? "chat:composerTarget.askBeside" : "chat:composerTarget.askInto")
                : undefined
            }
            onPick={choosingAside ? askAsideIn : composer.pick}
            onCancel={() => {
              setChoosingAside(false);
              composer.cancel();
            }}
          />
        ) : (
          <>
            <BarButton
              icon={copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
              label={copied ? t("chat:selection.copied") : t("chat:selection.copy")}
              onClick={copy}
            />
            {hasTargets && (
              <>
                <BarButton
                  icon={<TextCursorInput size={14} />}
                  label={t("chat:selection.copyToComposer")}
                  onClick={() => composer.start()}
                />
                <BarButton
                  icon={<UserQuestionIcon size={14} />}
                  label={t("chat:selection.askAside")}
                  onClick={askAside}
                />
              </>
            )}
            {onHighlight && onAddNote && (
              <AnnotateTools
                onHighlight={(color) => finish(() => onHighlight(bar.anchor, color))}
                onAddNote={() => finish(() => onAddNote(bar.anchor, { x: barLeft, y: bar.top }))}
              />
            )}
          </>
        )}
      </div>
    </OverlayPortal>
  );
}

/** 浮条右半段：颜色圆点 + 添加备注，用分隔线和左边的对话操作分开。 */
function AnnotateTools({
  onHighlight,
  onAddNote,
}: {
  onHighlight: (color: AnnotationColor) => void;
  onAddNote: () => void;
}) {
  const { t } = useTranslation("editor");
  return (
    <>
      <Divider />
      <span className="flex items-center">
        {ANNOTATION_COLORS.map((color) => (
          <ColorSwatch
            key={color}
            color={color}
            label={t(`annotations.color.${color}`)}
            onClick={() => onHighlight(color)}
          />
        ))}
      </span>
      <BarButton
        icon={<MessageSquarePlus size={14} aria-hidden="true" />}
        label={t("annotations.addNote")}
        onClick={onAddNote}
      />
    </>
  );
}
