import { useCallback, useEffect, useRef, useState } from "react";

const DEFAULT_TIMEOUT_MS = 5000;

export type TransientTone = "success" | "error";

/** 成功提示的包装：`show(transientSuccess(text))` 才显示成灰色「已保存」类提示。 */
export interface TransientSuccess {
  readonly kind: "success";
  readonly text: string;
}

export function transientSuccess(text: string): TransientSuccess {
  return { kind: "success", text };
}

/** `show` 收到普通字符串一律按错误显示（V7：错误红字，成功只闪灰字）。 */
export type TransientInput = string | TransientSuccess;

/**
 * 设置页的一次性状态提示（保存失败、清理完成、迁移结果等）。
 *
 * 同一 tab 内多个 section 共用一条提示位：后一条覆盖前一条并重置计时，卸载时清掉
 * 定时器避免在已卸载组件上 setState。
 */
export function useTransientMessage(defaultTimeoutMs = DEFAULT_TIMEOUT_MS) {
  const [message, setMessage] = useState<string | null>(null);
  const [tone, setTone] = useState<TransientTone>("error");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const show = useCallback(
    (input: TransientInput, timeoutMs = defaultTimeoutMs) => {
      clearTimer();
      if (typeof input === "string") {
        setTone("error");
        setMessage(input);
      } else {
        setTone("success");
        setMessage(input.text);
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setMessage(null);
      }, timeoutMs);
    },
    [clearTimer, defaultTimeoutMs],
  );

  return { message, tone, show };
}
