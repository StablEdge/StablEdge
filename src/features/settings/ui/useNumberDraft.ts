import { useEffect, useRef, useState } from "react";

/** 数字输入停顿多久后自动提交（X2：数字即时生效）。 */
export const SETTINGS_NUMBER_DEBOUNCE_MS = 600;

/**
 * 整数输入的草稿与提交（X2：即时生效）。键入停顿 `SETTINGS_NUMBER_DEBOUNCE_MS` 后，若数值已
 * 落在合法区间就自动提交；越界或非数字的半成品不提交，等**失焦或回车**（`commit`）时再夹取到
 * 区间内提交。这些设置项落在 sidecar 的 PUT 上，防抖避免逐字符打出一串半成品数值。
 */
export function useNumberDraft({
  value,
  min,
  max,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  // 最近一次已提交的值：防抖提交后 `value` 回传前失焦，不能再提交一遍。
  const committedRef = useRef(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    committedRef.current = value;
    setDraft(String(value));
  }, [value]);

  useEffect(() => clearTimer, []);

  const submit = (next: number) => {
    if (next === committedRef.current) return;
    committedRef.current = next;
    onCommitRef.current(next);
  };

  const change = (text: string) => {
    setDraft(text);
    clearTimer();
    const parsed = Number.parseInt(text, 10);
    if (Number.isNaN(parsed) || parsed < min || parsed > max) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      submit(parsed);
    }, SETTINGS_NUMBER_DEBOUNCE_MS);
  };

  const commit = () => {
    clearTimer();
    const parsed = Number.parseInt(draft, 10);
    if (Number.isNaN(parsed)) {
      setDraft(String(committedRef.current));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    setDraft(String(clamped));
    submit(clamped);
  };

  return { draft, change, commit };
}
