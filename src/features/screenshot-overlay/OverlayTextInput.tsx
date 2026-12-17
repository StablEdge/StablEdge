import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  SCREENSHOT_I18N_NS,
  TEXT_FONT_STACK,
  TEXT_FONT_WEIGHT,
  TEXT_LINE_HEIGHT,
  type AnnotationColor,
} from "./constants";
import type { Point } from "./geometry";

export interface OverlayTextInputProps {
  /** 文字框左上角（CSS 像素）。 */
  at: Point;
  /** 字号（CSS 像素），与落定后画进画布的字号一致。 */
  fontCssPx: number;
  color: AnnotationColor;
  value: string;
  onChange: (value: string) => void;
  /** Enter 或失焦：落定（空文本由模型丢弃）。 */
  onCommit: () => void;
  /** Esc：放弃这段文字。 */
  onDiscard: () => void;
}

/**
 * 文字标注的输入框：点一下出现在点击处，宽度随内容长。字体、字号、字重、行高与画布绘制
 * 用同一组常量，落定前后位置一致。
 */
export function OverlayTextInput(props: OverlayTextInputProps) {
  const { t } = useTranslation(SCREENSHOT_I18N_NS);
  const inputRef = useRef<HTMLInputElement>(null);

  // 等按下鼠标的那次焦点变化过去再聚焦，否则会被画布那次按下抢回去。
  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <input
      ref={inputRef}
      type="text"
      aria-label={t("text.inputLabel")}
      value={props.value}
      spellCheck={false}
      className="absolute z-20 m-0 min-w-8 border-0 bg-transparent p-0 outline-dashed outline-1 outline-brand [field-sizing:content]"
      style={{
        left: props.at.x,
        top: props.at.y,
        color: props.color,
        caretColor: props.color,
        fontFamily: TEXT_FONT_STACK,
        fontWeight: TEXT_FONT_WEIGHT,
        fontSize: props.fontCssPx,
        lineHeight: TEXT_LINE_HEIGHT,
      }}
      onChange={(event) => props.onChange(event.target.value)}
      onBlur={props.onCommit}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          props.onCommit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          props.onDiscard();
        }
      }}
    />
  );
}
