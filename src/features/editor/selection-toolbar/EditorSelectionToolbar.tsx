import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { OverlayPortal, useOverlayBrowserAvoidance } from "../../../shared/ui/overlay";
import { POPOVER_Z_INDEX } from "../../../shared/ui/modalConstants";
import type { ComposerContent } from "../../chat/composerContent";
import { ComposerTargetChoices } from "../../chat/ComposerTargetChoices";
import { useCopyToComposer } from "../../chat/composerTargets";
import { SELECTION_BAR_CLASS } from "../../side-ask/SelectionBarParts";
import {
  COPIED_FEEDBACK_MS,
  DEFAULT_ANNOTATION_COLOR,
  type AnnotationColor,
} from "../markdown-annotations/constants";
import "../markdown-annotations/annotations.css";
import { AnnotationNoteForm } from "./AnnotationNoteForm";
import {
  editorAnnotationsToChatContent,
  editorSelectionToChatContent,
  openAnnotationsInNewChat,
} from "./editorAnnotationChat";
import { EditorSelectionActions } from "./EditorSelectionActions";
import { placeSelectionBar, SELECTION_BAR_GAP, selectionBarBounds } from "./selectionBarPlacement";
import {
  EDITOR_ANNOTATE_ACTION as ANNOTATE_ACTION,
  EDITOR_ANNOTATE_ACTION_LABEL_KEY as ACTION_LABEL_KEY,
  type EditorAnnotateAction as AnnotateAction,
  type EditorSelectionSnapshot,
  type EditorSelectionToolbarHandle,
  type EditorSelectionToolbarProps,
} from "./selectionToolbarTypes";
import { useHeldSelection } from "./useHeldSelection";
import { useSelectionBarWidth } from "./useSelectionBarWidth";

type NoteInput = { note: string; color: AnnotationColor };

/** 输入框、按钮以外的地方按下不能抢走编辑器的选区。 */
function keepEditorSelection(event: MouseEvent) {
  const target = event.target as HTMLElement;
  if (!target.closest("textarea, input, button")) event.preventDefault();
}

/**
 * Office 编辑器的选区浮条（照搬 Markdown 预览浮条的外观与交互）：复制 / 引用到对话 / 标注 /
 * 标注并引用到对话 / 标注并新建对话。标注攒进 `session`，标注并引用、新建对话时连同之前攒的一次交出去，
 * 然后清空；「引用到对话」不建标注，只交这一个选区，也不动已攒的清单。
 */
export function EditorSelectionToolbar<A>({
  selection,
  session,
  copy,
  onDone,
  scrollRootRef,
  handleRef,
}: EditorSelectionToolbarProps<A>) {
  const { t } = useTranslation("editor");
  const barRef = useRef<HTMLDivElement>(null);
  const [action, setAction] = useState<AnnotateAction | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  const contentRef = useRef<ComposerContent>("");
  const getContent = useCallback(() => contentRef.current, []);
  const { clear } = session;
  const finishRef = useRef<() => void>(() => undefined);
  /** 这次写进输入框的是「引用到对话」：收尾时不清空已攒的标注。 */
  const quotingRef = useRef(false);
  const composer = useCopyToComposer(
    getContent,
    useCallback(() => finishRef.current(), []),
  );
  const { cancel: cancelChoice } = composer;
  const frozen = action !== null || composer.choosing;
  const { held, hide, show } = useHeldSelection(selection, frozen, barRef, scrollRootRef);
  const { width: barWidth, barRefCallback } = useSelectionBarWidth(
    barRef,
    `${held !== null}:${action}:${composer.choosing}:${copied}`,
  );

  const close = useCallback(() => {
    quotingRef.current = false;
    setAction(null);
    setCopied(false);
    cancelChoice();
    hide();
  }, [cancelChoice, hide]);
  finishRef.current = () => {
    if (!quotingRef.current) clear();
    close();
    onDone?.();
  };
  useEffect(() => {
    if (!held) {
      setAction(null);
      setCopied(false);
    }
  }, [held]);
  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  /** 把快照加进清单，再按 action 只攒 / 连同清单引用到对话 / 新建对话。 */
  const commit = (snap: EditorSelectionSnapshot<A>, next: AnnotateAction, input: NoteInput) => {
    const added = session.add({
      anchor: snap.anchor,
      ref: snap.ref,
      quote: snap.text,
      note: input.note,
      color: input.color,
    });
    const entries = [...session.annotations, added];
    if (next === ANNOTATE_ACTION.ANNOTATE) {
      close();
      onDone?.();
      return true;
    }
    if (next === ANNOTATE_ACTION.NEW_CHAT) {
      const opened = openAnnotationsInNewChat(entries, t);
      if (opened) finishRef.current();
      else close();
      return opened;
    }
    contentRef.current = editorAnnotationsToChatContent(entries, t);
    quotingRef.current = false;
    setAction(null);
    // 只有一个对话分屏时直接写进去并收尾；多个时浮条换成分屏选择。
    composer.start();
    return true;
  };
  const runRef = useRef<EditorSelectionToolbarHandle<A>["run"]>(() => false);
  runRef.current = (snap, next) => {
    if (next === ANNOTATE_ACTION.TO_CHAT) {
      if (composer.targets.length === 0) return false;
      // 多个分屏时分屏选择挂在这个快照处。
      if (composer.targets.length > 1) show(snap);
    }
    return commit(snap, next, { note: "", color: DEFAULT_ANNOTATION_COLOR });
  };
  /** 不建标注：选区按「标注并引用」同一口径落成引用，走同一条写入输入框（多个分屏先选）的路。 */
  const startQuote = (snap: EditorSelectionSnapshot<A>) => {
    contentRef.current = editorSelectionToChatContent(snap, t);
    quotingRef.current = true;
    composer.start();
  };
  const quoteRef = useRef<EditorSelectionToolbarHandle<A>["quote"]>(() => false);
  quoteRef.current = (snap) => {
    if (composer.targets.length === 0) return false;
    // 多个分屏时分屏选择挂在这个快照处。
    if (composer.targets.length > 1) show(snap);
    startQuote(snap);
    return true;
  };
  useImperativeHandle(
    handleRef,
    () => ({
      openNote: (snap, next) => {
        show(snap);
        setCopied(false);
        setAction(next);
      },
      run: (snap, next) => runRef.current(snap, next),
      quote: (snap) => quoteRef.current(snap),
    }),
    [show],
  );

  useOverlayBrowserAvoidance(Boolean(held), { overlayRef: barRef });
  if (!held) return null;
  // 水平夹在编辑器滚动容器（与窗口的交集）里：选区贴左右边时浮条不出界。
  const place = placeSelectionBar(held.rect, {
    width: barWidth,
    bounds: selectionBarBounds(scrollRootRef?.current ?? null),
  });
  const tall = action !== null && place.above;
  const style = tall
    ? { bottom: window.innerHeight - held.rect.top + SELECTION_BAR_GAP, left: place.left }
    : { top: place.top, left: place.left };

  const onCopy = () => {
    if (!copy()) return;
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(close, COPIED_FEEDBACK_MS);
  };
  const submit = (input: NoteInput) => {
    if (action) commit(held, action, input);
  };

  return (
    <OverlayPortal>
      <div
        ref={barRefCallback}
        role="toolbar"
        aria-label={t("selectionToolbar.label")}
        data-window-control="true"
        data-testid="editor-selection-toolbar"
        onMouseDown={keepEditorSelection}
        className={SELECTION_BAR_CLASS}
        style={{ ...style, zIndex: POPOVER_Z_INDEX }}
      >
        {composer.choosing ? (
          <ComposerTargetChoices
            layout="row"
            targets={composer.targets}
            onPick={composer.pick}
            onCancel={close}
          />
        ) : action ? (
          <AnnotationNoteForm
            quote={held.text}
            submitLabel={t(ACTION_LABEL_KEY[action])}
            onSubmit={submit}
            onCancel={close}
          />
        ) : (
          <EditorSelectionActions
            copied={copied}
            canReferToChat={composer.targets.length > 0}
            onCopy={onCopy}
            onQuote={() => startQuote(held)}
            onAnnotate={setAction}
          />
        )}
      </div>
    </OverlayPortal>
  );
}
