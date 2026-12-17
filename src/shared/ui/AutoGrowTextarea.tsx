import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type TextareaHTMLAttributes,
} from "react";
import { fitTextareaHeight, stripNewlines } from "./textareaFit";
import { isSubmitKey } from "./textLimit";

export interface AutoGrowTextareaProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "value" | "onChange" | "rows" | "onSubmit"
> {
  value: string;
  onValueChange: (value: string) => void;
  /** 最少显示几行（默认 1）。 */
  minRows?: number;
  /** 最多长到几行，之后出滚动条；不给则只受 CSS `max-h-*` 限制。 */
  maxRows?: number;
  /**
   * 单行：不允许换行符（粘贴时换成空格），Enter 触发 `onSubmit`；长内容照样折行显示全。
   * 用于网址、路径、命令行这类「一行但可能很长」的值。
   */
  singleLine?: boolean;
  /** 主操作：单行模式按 Enter，多行模式按 Ctrl+Enter / Cmd+Enter。 */
  onSubmit?: () => void;
}

/**
 * 随内容自动长高的文本框。多行模式下 Enter 换行、Ctrl+Enter 执行主操作；
 * Esc 不做任何事（不清空内容），由调用方按需处理。
 */
export const AutoGrowTextarea = forwardRef<HTMLTextAreaElement, AutoGrowTextareaProps>(
  function AutoGrowTextarea(
    {
      value,
      onValueChange,
      minRows = 1,
      maxRows,
      singleLine = false,
      onSubmit,
      onKeyDown,
      className,
      ...props
    },
    forwardedRef,
  ) {
    const ref = useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(forwardedRef, () => ref.current as HTMLTextAreaElement);

    useLayoutEffect(() => {
      if (ref.current) fitTextareaHeight(ref.current, minRows, maxRows);
    }, [value, minRows, maxRows]);

    // 宽度变了折行也变：只在宽度变化时重算，自己改高度触发的回调不再算一次。
    useLayoutEffect(() => {
      const el = ref.current;
      if (!el || typeof ResizeObserver !== "function") return undefined;
      let width = el.clientWidth;
      const observer = new ResizeObserver(() => {
        if (el.clientWidth === width) return;
        width = el.clientWidth;
        fitTextareaHeight(el, minRows, maxRows);
      });
      observer.observe(el);
      return () => observer.disconnect();
    }, [minRows, maxRows]);

    const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
      onKeyDown?.(event);
      if (event.defaultPrevented) return;
      if (singleLine && event.key === "Enter") {
        // 单行框里任何组合的 Enter 都不插入换行；输入法组字时的回车照常交给输入法。
        if (event.nativeEvent.isComposing === true) return;
        event.preventDefault();
        onSubmit?.();
        return;
      }
      if (!singleLine && isSubmitKey(event) && onSubmit) {
        event.preventDefault();
        onSubmit();
      }
    };

    return (
      <textarea
        {...props}
        ref={ref}
        rows={minRows}
        value={value}
        aria-multiline={singleLine ? false : undefined}
        onChange={(event) => {
          const next = event.target.value;
          onValueChange(singleLine ? stripNewlines(next) : next);
        }}
        onKeyDown={handleKeyDown}
        className={`resize-none break-words ${className ?? ""}`}
      />
    );
  },
);
