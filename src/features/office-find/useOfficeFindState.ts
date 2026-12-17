/**
 * 查找条自身的状态（PPT、Word 共用）：开关、查找词、两个选项、聚焦请求，以及防抖后的
 * 查找参数——打字和编辑文档都要等 OFFICE_FIND_RECOUNT_DEBOUNCE_MS 停下来再重新数。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { OFFICE_FIND_RECOUNT_DEBOUNCE_MS } from "./constants";
import { normalizeQuery, type OfficeFindOptions } from "./officeFindMatch";

export interface OfficeFindQuery {
  query: string;
  options: OfficeFindOptions;
}

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (Object.is(value, debounced)) return;
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, debounced, delayMs]);
  return debounced;
}

export function useOfficeFindState() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);

  const live = useMemo<OfficeFindQuery>(
    () => ({ query, options: { matchCase, wholeWord } }),
    [query, matchCase, wholeWord],
  );
  const settled = useDebouncedValue(live, OFFICE_FIND_RECOUNT_DEBOUNCE_MS);

  const openWith = useCallback((prefill: string | null) => {
    if (prefill) setQuery(prefill);
    setOpen(true);
    setFocusRequest((value) => value + 1);
  }, []);

  return {
    open,
    setOpen,
    openWith,
    query,
    setQuery,
    matchCase,
    toggleMatchCase: useCallback(() => setMatchCase((value) => !value), []),
    wholeWord,
    toggleWholeWord: useCallback(() => setWholeWord((value) => !value), []),
    focusRequest,
    /** 防抖后真正用来查的参数；查找条关着时不查。 */
    settled: open ? settled : null,
    /** 查找词或选项还没稳定下来（计数位转圈）。 */
    pending: open && settled !== live,
    /** 输入框是空的（或全是空白）。 */
    empty: normalizeQuery(query, live.options) === "",
  };
}

export type OfficeFindState = ReturnType<typeof useOfficeFindState>;

/** 查找参数是否变了（换了词或选项）：变了要重新定位到当前页之后的第一个命中。 */
export function sameFindQuery(a: OfficeFindQuery | null, b: OfficeFindQuery | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.query === b.query &&
    a.options.matchCase === b.options.matchCase &&
    a.options.wholeWord === b.options.wholeWord
  );
}
