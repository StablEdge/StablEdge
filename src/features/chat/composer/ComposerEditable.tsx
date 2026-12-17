/**
 * 对话输入的编辑区本体：主输入框、已发送气泡的编辑态、排队消息的编辑态挂的是同一个组件。
 *
 * 只负责 contentEditable 本身的共性——chip 单击（× 移除 / 铉住悬停卡）与双击打开、技能与能力
 * chip 的悬停卡、chip 与选中文字拖动、输入法组合状态、统一的排版、Tab 缩进、chip 前后的光标
 * 边界（锚点、光标校正、Backspace / Delete 整块删 chip，见 `chipBoundary`）；发送 / 保存、
 * 补全菜单、附件状态由挂载处通过回调注入。
 */
import { useRef } from "react";
import type React from "react";
import { applyIndent } from "./composerIndent";
import { handleComposerCopy } from "./composerClipboard";
import { markPlainPaste } from "./linkPaste";
import { isComposingKey, markCompositionEnd } from "./composerKeys";
import { COMPOSER_EDITABLE_CLASS, COMPOSER_LINE_HEIGHT } from "../../../components/Chat/chatInput";
import { isChatChipTarget, preventDoublePressSelect } from "../chips/chatChipMarker";
import { useComposerChipCard } from "../chips/useComposerChipCard";
import { handleComposerChipClick, handleComposerChipDoubleClick } from "./composerChipClick";
import { useChipPointerDrag } from "./useChipPointerDrag";
import { useTextSelectionDrag } from "./useTextSelectionDrag";
import { useChipCaretBoundary } from "./useChipCaretBoundary";
import { handleChipBoundaryKey } from "./chipBoundaryKeys";

export interface ComposerEditableProps {
  editableRef: React.RefObject<HTMLDivElement | null>;
  composingRef: React.MutableRefObject<boolean>;
  /** 内容被 chip 操作（移除 / 拖动）改动后同步。 */
  onMutate: () => void;
  onRemoveFile?: (fileId: string) => void;
  onInput?: () => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  onPaste?: (event: React.ClipboardEvent) => void;
  onContextMenu?: (event: React.MouseEvent<HTMLDivElement>) => void;
  onCompositionEnd?: () => void;
  readOnly?: boolean;
  /** 高度上限、留白等挂载处差异。 */
  className?: string;
  /** 主输入框拖动调高时的最小 / 最大高度（P-039）。 */
  style?: React.CSSProperties;
  ariaLabel?: string;
  testId?: string;
}

export function ComposerEditable({
  editableRef,
  composingRef,
  onMutate,
  onRemoveFile,
  onInput,
  onKeyDown,
  onPaste,
  onContextMenu,
  onCompositionEnd,
  readOnly = false,
  className = "",
  style,
  ariaLabel,
  testId,
}: ComposerEditableProps) {
  useChipPointerDrag(editableRef, onMutate, readOnly);
  useTextSelectionDrag(editableRef, composingRef, onMutate, readOnly);
  useChipCaretBoundary(editableRef, composingRef, readOnly);
  const chipCard = useComposerChipCard(editableRef);
  // 按过 Esc 后下一次 Tab 恢复为移动焦点，键盘用户不会被缩进困在输入框里。
  const tabEscapesRef = useRef(false);
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // 挂载处先处理：补全菜单打开时 Tab 是确认候选，会 preventDefault。
    onKeyDown?.(event);
    if (event.code === "KeyV" && event.shiftKey && (event.ctrlKey || event.metaKey)) {
      markPlainPaste();
    }
    if (event.key === "Escape") {
      tabEscapesRef.current = true;
      return;
    }
    if (event.key !== "Tab") {
      tabEscapesRef.current = false;
      const el = editableRef.current;
      if (el && !isComposingKey(event, composingRef)) {
        handleChipBoundaryKey(el, event, { onMutate, onRemoveFile });
      }
      return;
    }
    if (event.defaultPrevented || isComposingKey(event, composingRef)) return;
    if (tabEscapesRef.current || event.altKey || event.ctrlKey || event.metaKey) {
      tabEscapesRef.current = false;
      return;
    }
    const el = editableRef.current;
    if (!el) return;
    event.preventDefault();
    // execCommand 会自己触发 input；直接改 DOM 的兆底路径不会，这里统一同步一次。
    if (applyIndent(el, event.shiftKey)) (onInput ?? onMutate)();
  };
  const handleClipboard = (event: React.ClipboardEvent<HTMLDivElement>, cut: boolean) => {
    const el = editableRef.current;
    if (!el) return;
    if (handleComposerCopy(event, el, cut && !readOnly)) (onInput ?? onMutate)();
  };
  return (
    <>
      <div
        ref={editableRef}
        contentEditable={!readOnly}
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-readonly={readOnly}
        aria-label={ariaLabel}
        data-testid={testId}
        tabIndex={readOnly ? -1 : 0}
        onInput={readOnly ? undefined : onInput}
        onKeyDown={readOnly ? undefined : handleKeyDown}
        onPaste={readOnly ? (event) => event.preventDefault() : onPaste}
        onCopy={(event) => handleClipboard(event, false)}
        onCut={(event) => {
          // 只读时剪切退化为复制，不改内容。
          if (readOnly) event.preventDefault();
          handleClipboard(event, true);
        }}
        onContextMenu={onContextMenu}
        onClick={(event) => {
          if (readOnly || handleComposerChipClick(event, { onMutate, onRemoveFile })) return;
          chipCard.pinFromClick(event);
        }}
        onDoubleClick={(event) => {
          if (!readOnly && handleComposerChipDoubleClick(event)) chipCard.close();
        }}
        onMouseDown={(event) => {
          // 双击包裹不触发浏览器选词；正文文字上双击选词不受影响。
          if (isComposerChipTarget(event.target)) preventDoublePressSelect(event);
        }}
        onMouseOver={chipCard.onMouseOver}
        onMouseOut={chipCard.onMouseOut}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          markCompositionEnd(composingRef);
          onCompositionEnd?.();
        }}
        className={`${COMPOSER_EDITABLE_CLASS} ${className}`}
        style={{ ...style, lineHeight: COMPOSER_LINE_HEIGHT }}
      />
      {chipCard.popover}
    </>
  );
}

/** 输入框里的 chip 都是 contenteditable=false 的整块（含各类包裹）。 */
function isComposerChipTarget(target: EventTarget | null): boolean {
  const element = target instanceof Element ? target : null;
  return isChatChipTarget(target) || !!element?.closest('[contenteditable="false"]');
}
