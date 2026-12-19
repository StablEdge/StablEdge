/**
 * 表格查找替换（稿 11）：共用 OfficeFindBar，命中由 worker 的 query kind "find" 给（按 表 → 行 → 列）。
 *
 * - 打开时不跳；Enter / F3 从活动格往后找（同 Excel「查找下一个」），之后沿命中顺序走。
 * - 查整个工作簿（开关，需宿主能切表）：命中在别的表时先切表，切过去再选中那一格。
 * - 替换：当前一格 = 把范围限定在这一格的 xlsx_replace_text；全部替换 = 整表 / 整簿。公式格不替换。
 *   替换后重新查，「已替换 N 处」按前后命中数之差算。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { OfficeOp, XlsxFindHit, XlsxSheetMeta } from "../../../generated/commands";
import { isMacOS } from "../../../platform/os";
import { OFFICE_FIND_PREFILL_MAX_CHARS, officeFindKeyHints } from "../../office-find/constants";
import type { OfficeFindBarProps } from "../../office-find/OfficeFindBar";
import { findMatchOffsets } from "../../office-find/officeFindMatch";
import { useOfficeFindHotkeys } from "../../office-find/useOfficeFindHotkeys";
import { useOfficeFindState } from "../../office-find/useOfficeFindState";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxGridApi } from "../ui/gridTypes";
import {
  activeCellPrefill,
  findQuery,
  hitLocation,
  hitRange,
  hitSelection,
  sameCell,
  stepFromCell,
  stepIndex,
} from "./findModel";
import { cellTextAt } from "./hitSelection";
import { replaceAllOp } from "./toolOps";

type FindResult = { query: object; hits: XlsxFindHit[]; truncated: boolean };

export type XlsxFindOptions = {
  session: XlsxSessionHandle;
  sheetId: string;
  /** 表清单（工作簿范围时显示「表名!格」、定命中顺序）。 */
  sheets: readonly XlsxSheetMeta[];
  api: XlsxGridApi | null;
  editable: boolean;
  sendOps: (ops: OfficeOp[]) => Promise<boolean>;
  /** 宿主切表；不传就只能查当前表（没有「整个工作簿」开关）。 */
  onSelectSheet?: (sheetId: string) => void;
};

export function useXlsxFind(options: XlsxFindOptions) {
  const { session, sheetId, sheets, api, editable, sendOps, onSelectSheet } = options;
  const { t } = useTranslation("editor");
  const state = useOfficeFindState();
  const [workbook, setWorkbook] = useState(false);
  const [result, setResult] = useState<FindResult | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceValue, setReplaceValue] = useState("");
  const [replaceNotice, setReplaceNotice] = useState<string | null>(null);
  /** 替换后重查完：定到这个序号（替换当前一格）/ 算替换了几处（全部替换）。 */
  const afterReplace = useRef<{ keep: number } | { before: number } | null>(null);
  const pendingReveal = useRef<XlsxFindHit | null>(null);
  const sheetIdRef = useRef(sheetId);
  sheetIdRef.current = sheetId;
  const sheetOrder = useMemo(() => sheets.map((s) => s.sheetId), [sheets]);

  const { settled, empty, open } = state;
  const scopeSheet = workbook && onSelectSheet ? null : sheetId;
  const query = useMemo(
    () =>
      settled && !empty
        ? findQuery(
            settled.query,
            { matchCase: settled.options.matchCase, wholeCell: settled.options.wholeWord },
            scopeSheet,
          )
        : null,
    [settled, empty, scopeSheet],
  );

  const reveal = useCallback(
    (hit: XlsxFindHit | undefined) => {
      if (!hit || !api) return;
      if (hit.sheetId !== sheetIdRef.current) {
        if (!onSelectSheet) return;
        pendingReveal.current = hit;
        onSelectSheet(hit.sheetId);
        return;
      }
      api.dispatch({ type: "set", selection: hitSelection(hit) });
    },
    [api, onSelectSheet],
  );
  useEffect(() => {
    const hit = pendingReveal.current;
    if (!hit || !api || hit.sheetId !== sheetId) return;
    pendingReveal.current = null;
    api.dispatch({ type: "set", selection: hitSelection(hit) });
  }, [api, sheetId]);

  // 重新打开查找条时重查一次（关着期间可能改过表）。
  useEffect(() => {
    if (open) setRefresh((n) => n + 1);
  }, [open]);

  useEffect(() => {
    if (!query) {
      setResult(null);
      setCurrentIndex(-1);
      return undefined;
    }
    let alive = true;
    const done = (hits: XlsxFindHit[], truncated: boolean) => {
      if (!alive) return;
      setResult({ query, hits, truncated });
      const pending = afterReplace.current;
      afterReplace.current = null;
      if (pending && "keep" in pending && hits.length > 0) {
        const index = pending.keep < hits.length ? pending.keep : 0;
        setCurrentIndex(index);
        reveal(hits[index]);
        return;
      }
      if (pending && "before" in pending) {
        const count = Math.max(0, pending.before - hits.length);
        setReplaceNotice(
          count > 0
            ? t("office.find.replacedCount", { count })
            : t("office.xlsxTools.find.replaceNone"),
        );
      }
      setCurrentIndex(-1);
    };
    session.query(query).then(
      (res) => (res.kind === "find" ? done(res.hits, res.truncated) : done([], false)),
      () => done([], false),
    );
    return () => {
      alive = false;
    };
  }, [query, refresh, reveal, session, t]);

  const hits = useMemo(() => result?.hits ?? [], [result]);
  const step = useCallback(
    (delta: 1 | -1) => {
      if (!api || hits.length === 0) return;
      const { active } = api.selection();
      const sheet = sheetIdRef.current;
      const next = sameCell(hits[currentIndex], sheet, active.row, active.col)
        ? stepIndex(currentIndex, delta, hits.length)
        : stepFromCell(hits, { sheetId: sheet, r: active.row, c: active.col }, delta, sheetOrder);
      setCurrentIndex(next);
      reveal(hits[next]);
    },
    [api, currentIndex, hits, reveal, sheetOrder],
  );
  const onNext = useCallback(() => step(1), [step]);
  const onPrev = useCallback(() => step(-1), [step]);

  const { openWith, setOpen } = state;
  const queryText = state.query;
  const openFind = useCallback(
    (prefill: string | null) => {
      const fromCell =
        api && !queryText
          ? activeCellPrefill(
              cellTextAt(api, api.selection().active.row, api.selection().active.col),
              OFFICE_FIND_PREFILL_MAX_CHARS,
            )
          : null;
      openWith(prefill ?? fromCell);
    },
    [api, openWith, queryText],
  );
  const onClose = useCallback(() => {
    setOpen(false);
    api?.rootElement()?.focus();
  }, [api, setOpen]);

  const rootRef = useMemo(() => ({ current: api?.rootElement() ?? null }), [api]);
  useOfficeFindHotkeys(rootRef, {
    open,
    onOpen: openFind,
    onOpenReplace: editable
      ? (prefill) => {
          openFind(prefill);
          setReplaceOpen(true);
        }
      : undefined,
    onNext,
    onPrev,
    disabled: !api,
  });

  useEffect(() => setReplaceNotice(null), [settled, replaceValue]);
  const busy = state.pending || (query !== null && result?.query !== query);
  const current = currentIndex >= 0 ? hits[currentIndex] : undefined;
  const replaceOptions = {
    matchCase: settled?.options.matchCase ?? false,
    wholeCell: settled?.options.wholeWord ?? false,
  };
  const onReplace = () => {
    if (!current || !settled || busy) return;
    const stays = findMatchOffsets(replaceValue, settled.query, settled.options).length > 0;
    afterReplace.current = { keep: currentIndex + (stays ? 1 : 0) };
    const scope = { sheetId: current.sheetId, range: hitRange(current) };
    void sendOps([replaceAllOp(scope, settled.query, replaceValue, replaceOptions)]).then((ok) => {
      if (ok) setRefresh((n) => n + 1);
      else afterReplace.current = null;
    });
  };
  const onReplaceAll = () => {
    if (!settled || busy || hits.length === 0) return;
    afterReplace.current = { before: hits.length };
    const scope = { sheetId: scopeSheet, range: null };
    void sendOps([replaceAllOp(scope, settled.query, replaceValue, replaceOptions)]).then((ok) => {
      if (ok) setRefresh((n) => n + 1);
      else afterReplace.current = null;
    });
  };

  const sheetName = (id: string) => sheets.find((s) => s.sheetId === id)?.name ?? id;
  const bar: OfficeFindBarProps = {
    open,
    query: state.query,
    onQueryChange: state.setQuery,
    matchCase: state.matchCase,
    wholeWord: state.wholeWord,
    onToggleMatchCase: state.toggleMatchCase,
    onToggleWholeWord: state.toggleWholeWord,
    wholeWordLabel: t("office.xlsxTools.find.wholeCell"),
    counter: empty
      ? null
      : busy && hits.length === 0
        ? null
        : hits.length === 0
          ? "none"
          : { current: currentIndex + 1, total: hits.length, truncated: !!result?.truncated },
    busy,
    locationLabel:
      current && scopeSheet === null ? hitLocation(current, sheetName(current.sheetId)) : null,
    focusRequest: state.focusRequest,
    onNext,
    onPrev,
    onClose,
    replace: editable
      ? {
          expanded: replaceOpen,
          onToggleExpanded: () => setReplaceOpen((v) => !v),
          // macOS 的替换键 ⌥⌘F 不好猜，开关上提示；Windows 口径不变（原来就没有提示）。
          toggleShortcut: isMacOS() ? officeFindKeyHints().openReplace : undefined,
          value: replaceValue,
          onValueChange: setReplaceValue,
          onReplace,
          onReplaceAll,
          canReplace: !!current && !busy,
          canReplaceAll: hits.length > 0 && !busy,
          notice: replaceNotice,
        }
      : undefined,
  };
  return {
    bar,
    openFind,
    workbook: onSelectSheet ? { on: workbook, toggle: () => setWorkbook((v) => !v) } : null,
  };
}

export type XlsxFindController = ReturnType<typeof useXlsxFind>;
