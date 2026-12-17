/**
 * 跨段选区的隐藏接收框：跨段时焦点在这里，复制、键盘、打字、输入法、剪切、粘贴都从这里进。
 * 里面放选中的纯文字并全选，读屏能念出选中内容。固定定位、不响应鼠标：聚焦不会滚动纸面；
 * 输入法组合期间挪到选区起点，候选框跟着出现在那里。
 * 文字不交给 React 受控（受控回填会打断输入法组合），在这里按需写回。
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { officeFocusHomeProps } from "../../office-save/officeEditorFocus";
import type { DocxSelectionSinkInput } from "./useDocxSelectionSinkInput";
import type { DocxCrossSelection } from "./useDocxCrossSelection";

const SINK_STYLE = {
  position: "fixed",
  left: 0,
  top: 0,
  width: 1,
  height: 1,
  padding: 0,
  border: 0,
  opacity: 0,
  resize: "none",
  overflow: "hidden",
  pointerEvents: "none",
} as const;

function resetSink(el: HTMLTextAreaElement, text: string): void {
  el.style.left = `${SINK_STYLE.left}px`;
  el.style.top = `${SINK_STYLE.top}px`;
  if (el.value !== text) el.value = text;
  if (document.activeElement === el) el.select();
}

export function DocxSelectionSink({
  sink,
  input,
}: {
  sink: DocxCrossSelection["sink"];
  input: DocxSelectionSinkInput;
}) {
  const { t } = useTranslation("editor");
  const { ref, text, onCopy } = sink;
  const textRef = useRef(text);
  const composingRef = useRef(false);
  const inputRef = useRef(input);
  inputRef.current = input;

  useLayoutEffect(() => {
    textRef.current = text;
    const el = ref.current;
    if (el && !composingRef.current) resetSink(el, text);
  }, [ref, text]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onBeforeInput = (event: InputEvent) => inputRef.current.onBeforeInput(event);
    const onCompositionStart = () => {
      composingRef.current = true;
      const rect = inputRef.current.compositionAnchor();
      if (!rect) return;
      el.style.left = `${rect.left}px`;
      el.style.top = `${rect.top}px`;
    };
    const onCompositionEnd = (event: CompositionEvent) => {
      composingRef.current = false;
      // 上屏文字已经进了接收框：先还原再交给范围编辑，被拒时接收框仍是选中文字。
      resetSink(el, textRef.current);
      inputRef.current.onCompositionEnd(event.data);
    };
    el.addEventListener("beforeinput", onBeforeInput);
    el.addEventListener("compositionstart", onCompositionStart);
    el.addEventListener("compositionend", onCompositionEnd);
    return () => {
      el.removeEventListener("beforeinput", onBeforeInput);
      el.removeEventListener("compositionstart", onCompositionStart);
      el.removeEventListener("compositionend", onCompositionEnd);
    };
  }, [ref]);

  return (
    <textarea
      ref={ref}
      aria-label={t("office.docx.select.sinkLabel")}
      data-docx-selection-sink=""
      // 有跨段选区时把自己设成焦点落脚点：点「保存」等按钮后焦点回到这里，复制、删除、Esc 照常生效。
      {...(text ? officeFocusHomeProps : {})}
      tabIndex={-1}
      defaultValue={text}
      onFocus={(event) => event.currentTarget.select()}
      onCopy={onCopy}
      onCut={input.onCut}
      onPaste={input.onPaste}
      style={SINK_STYLE}
    />
  );
}
