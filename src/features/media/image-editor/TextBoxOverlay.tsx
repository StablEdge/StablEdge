import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  ESCAPE_KEY,
  TEXT_BOX_EXTRA_WIDTH_SCREEN_PX,
  TEXT_BOX_MIN_WIDTH_SCREEN_PX,
  TEXT_FONT_FAMILY,
  TEXT_FONT_WEIGHT,
  TEXT_LINE_HEIGHT_RATIO,
} from "./annotatorConstants";
import { measureTextWidth } from "./renderShapes";
import { textLines } from "./shapes";

/** 正在编辑的文字框：位置、字号为原图像素。 */
export interface TextEditSession {
  /** 编辑已有文字时为其 id，新建时为 null。 */
  shapeId: string | null;
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

export interface TextBoxOverlayProps {
  session: TextEditSession;
  /** 显示比例：屏幕像素 / 原图像素。 */
  scale: number;
  /** 失焦或 Esc 时提交；空文本由调用方丢弃。 */
  onCommit: (text: string) => void;
}

/**
 * 原生 textarea 浮层。叠在标注画布上方，绝对定位到原图坐标 × 显示比例处，
 * 字体与画到图上的文字一致，所见即所得。
 */
export function TextBoxOverlay({ session, scale, onCommit }: TextBoxOverlayProps) {
  const { t } = useTranslation("chat");
  const [value, setValue] = useState(session.text);
  const ref = useRef<HTMLTextAreaElement>(null);
  const committedRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const commit = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommit(value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 键盘事件只留在 textarea 里：Esc 只提交文字，不让外层查看器把编辑模式也关了。
    event.stopPropagation();
    if (event.key === ESCAPE_KEY) {
      event.preventDefault();
      commit();
    }
  };

  const fontSize = session.fontSize * scale;
  const lines = textLines(value);
  const widestLine = Math.max(0, ...lines.map((line) => measureTextWidth(line, session.fontSize)));
  const width = Math.max(
    TEXT_BOX_MIN_WIDTH_SCREEN_PX,
    widestLine * scale + TEXT_BOX_EXTRA_WIDTH_SCREEN_PX,
  );

  return (
    <textarea
      ref={ref}
      value={value}
      rows={lines.length}
      spellCheck={false}
      aria-label={t("imageEditor.textBoxLabel")}
      placeholder={t("imageEditor.textBoxPlaceholder")}
      onChange={(event) => setValue(event.target.value)}
      onBlur={commit}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => event.stopPropagation()}
      className="absolute z-10 resize-none overflow-hidden whitespace-pre rounded border border-dashed border-brand-500 bg-transparent p-0 outline-none placeholder:text-fg-subtle"
      style={{
        left: session.x * scale,
        top: session.y * scale,
        width,
        color: session.color,
        fontSize,
        fontFamily: TEXT_FONT_FAMILY,
        fontWeight: TEXT_FONT_WEIGHT,
        lineHeight: TEXT_LINE_HEIGHT_RATIO,
      }}
    />
  );
}
