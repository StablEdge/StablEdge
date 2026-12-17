import { useCallback, useEffect, useRef, useState } from "react";
import { useOverlayBrowserAvoidance } from "../../../shared/ui/overlay/browserAvoidance";
import { useTranslation } from "react-i18next";
import type { Terminal } from "@xterm/xterm";
import { Check, Copy, MessagesSquare, Quote } from "../../../shared/ui/icons";
import type { TerminalSessionInfo } from "../../../generated/commands";
import { OverlayPortal } from "../../../shared/ui/overlay";
import { POPOVER_Z_INDEX } from "../../../shared/ui/modalConstants";
import { copyTextToClipboard } from "../../../components/Layout/projectFiles/fileActions";
import type { ComposerContent } from "../../chat/composerContent";
import { ComposerTargetChoices } from "../../chat/ComposerTargetChoices";
import { useCopyToComposer } from "../../chat/composerTargets";
import {
  clampSelectionBarCenter,
  selectionBarBounds,
} from "../../editor/selection-toolbar/selectionBarPlacement";
import { useSelectionBarWidth } from "../../editor/selection-toolbar/useSelectionBarWidth";
import { askContentInSidePane, useCanSplitAside } from "../../side-ask/sideAsk";
import { UserQuestionIcon } from "../../side-ask/userQuestionIcon";
import {
  SELECTION_BAR_CLASS,
  SelectionBarButton,
  SelectionBarDivider,
} from "../../side-ask/SelectionBarParts";
import {
  captureTerminalSelection,
  type CapturedTerminalSelection,
} from "./captureTerminalSelection";

/** 浮条离松开鼠标处的间距、下方放不下时翻上去要预留的高度，以及「已复制」停留时长。 */
const BAR_GAP = 10;
const BAR_HEIGHT = 44;
const COPIED_FEEDBACK_MS = 900;

interface BarState {
  picked: CapturedTerminalSelection;
  top: number;
  left: number;
}

function barPosition(x: number, y: number): { top: number; left: number } {
  const below = y + BAR_GAP;
  const top = below + BAR_HEIGHT > window.innerHeight ? y - BAR_GAP - BAR_HEIGHT : below;
  return { top, left: x };
}

/**
 * 终端里拖选后浮出，按钮和编辑器选区浮条对齐（P-046，用户 12-16 18:3x）：
 * 复制｜引用到对话 ‖ 新建对话｜在旁边的对话框提问。终端画不了标注高亮，所以没有标注三项。
 * 写进对话的是 `<terminal:{...}>` 引用（带终端归属、Agent 终端所属对话、行号；超过 200 行只留行号与锚点）。
 * 「新建对话」不要求已有对话分屏：在聚焦的分屏里新开一个对话，项目跟着终端所属对话走，只预填不发送。
 */
export function TerminalSelectionBar({
  term,
  session,
}: {
  term: Terminal | null;
  session: TerminalSessionInfo | null;
}) {
  const { t } = useTranslation("chat");
  const [bar, setBar] = useState<BarState | null>(null);
  const [copied, setCopied] = useState(false);
  const [choosingAside, setChoosingAside] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const canSplitAside = useCanSplitAside();
  const contentRef = useRef<ComposerContent>("");
  contentRef.current = bar ? [{ kind: "terminalRef", ref: bar.picked.ref }] : "";

  const hide = useCallback(() => {
    setBar(null);
    setCopied(false);
    setChoosingAside(false);
  }, []);
  const clearSelection = useCallback(() => {
    term?.clearSelection();
    hide();
  }, [hide, term]);
  const getContent = useCallback(() => contentRef.current, []);
  const composer = useCopyToComposer(getContent, clearSelection);
  const { cancel: cancelComposerChoice } = composer;
  const { width: barWidth, barRefCallback } = useSelectionBarWidth(
    barRef,
    `${bar !== null}:${composer.choosing || choosingAside}:${copied}`,
  );
  useEffect(() => {
    if (!bar) cancelComposerChoice();
  }, [bar, cancelComposerChoice]);

  useEffect(() => {
    const host = term?.element;
    if (!term || !host) return undefined;
    let timer: number | null = null;
    // xterm 在 mouseup 后才定稿选区（含双击选词），下一拍再读。
    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0 || !host.contains(event.target as Node)) return;
      const { clientX, clientY } = event;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        const picked = captureTerminalSelection(term, sessionRef.current);
        setCopied(false);
        setBar(picked ? { picked, ...barPosition(clientX, clientY) } : null);
      }, 0);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    const selectionSub = term.onSelectionChange(() => {
      if (!term.hasSelection()) hide();
    });
    const scrollSub = term.onScroll(hide);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("contextmenu", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      selectionSub.dispose();
      scrollSub.dispose();
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("contextmenu", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, [hide, term]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  useOverlayBrowserAvoidance(Boolean(bar), { overlayRef: barRef });
  if (!bar) return null;
  // 按实际宽度整条夹在窗口里：贴右边松开鼠标时浮条往左移，不出界。
  const barLeft = clampSelectionBarCenter(bar.left, barWidth, selectionBarBounds(null));

  const finish = (action: () => void) => {
    action();
    clearSelection();
  };
  const copy = () => {
    void copyTextToClipboard(bar.picked.text);
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(hide, COPIED_FEEDBACK_MS);
  };
  // Agent 终端以它所属的对话为基准开在旁边；多个分屏时先让用户选。
  const askAside = () => {
    if (composer.targets.length > 1) setChoosingAside(true);
    else
      finish(() => askContentInSidePane(contentRef.current, { threadId: bar.picked.ref.threadId }));
  };
  const openNewChat = () =>
    finish(() =>
      askContentInSidePane(contentRef.current, { threadId: bar.picked.ref.threadId, mode: "into" }),
    );
  const askAsideIn = (threadId: string) =>
    finish(() =>
      askContentInSidePane(contentRef.current, {
        threadId,
        mode: canSplitAside ? "beside" : "into",
      }),
    );
  const choosing = composer.choosing || choosingAside;
  const hasTargets = composer.targets.length > 0;

  return (
    <OverlayPortal>
      <div
        ref={barRefCallback}
        role="toolbar"
        aria-label={t("selection.toolbar")}
        data-window-control="true"
        data-testid="terminal-selection-toolbar"
        // 按下浮条不能让 xterm 收起选区。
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
                ? t(canSplitAside ? "composerTarget.askBeside" : "composerTarget.askInto")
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
            <SelectionBarButton
              icon={copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
              label={copied ? t("selection.copied") : t("selection.copy")}
              onClick={copy}
            />
            {hasTargets && (
              <SelectionBarButton
                icon={<Quote size={14} />}
                label={t("editor:office.reference.toChat")}
                onClick={() => composer.start()}
                testId="terminal-selection-copy-to-composer"
              />
            )}
            <SelectionBarDivider />
            <SelectionBarButton
              icon={<MessagesSquare size={14} />}
              label={t("tabs.newThread")}
              onClick={openNewChat}
              testId="terminal-selection-new-chat"
            />
            {hasTargets && (
              <SelectionBarButton
                icon={<UserQuestionIcon size={14} />}
                label={t("selection.askAside")}
                onClick={askAside}
                testId="terminal-selection-ask-aside"
              />
            )}
          </>
        )}
      </div>
    </OverlayPortal>
  );
}
