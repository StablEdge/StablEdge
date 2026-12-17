/**
 * PPT 编辑器的查找：数命中、记当前是第几个、上一个 / 下一个时翻页，并给查找条、画布高亮层、
 * 备注条、缩略图角标准备数据。
 *
 * - 跳到命中只翻页并高亮，不改选中的对象（选区决定格式改到谁、Ctrl+C 引用谁、批注指定谁）。
 * - 改了查找词或选项：定位到当前页（含）之后的第一个命中，必要时翻页。
 * - 编辑文档（含撤销 / 重做）：防抖后重新数，当前序号夹在范围内，不自动翻页。
 * - 替换：「替换」和「全部替换」各是一次 history.edit（一步撤销）；备注只读不替换。
 *   替换当前一个后，重数完定到它后面的那个命中。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { PptxModel } from "../../../components/editor/office/pptx/model/pptxModel";
import { focusOfficeEditorHome, officeEditorOf } from "../../office-save/officeEditorFocus";
import { OFFICE_FIND_KEY_HINT_OPEN_REPLACE, OFFICE_FIND_RECOUNT_DEBOUNCE_MS } from "../constants";
import type { OfficeFindBarProps } from "../OfficeFindBar";
import { capCount } from "../officeFindMatch";
import { isMacPlatform, useOfficeFindHotkeys } from "../useOfficeFindHotkeys";
import {
  sameFindQuery,
  useDebouncedValue,
  useOfficeFindState,
  type OfficeFindQuery,
} from "../useOfficeFindState";
import {
  collectPptxFindMatches,
  firstMatchFrom,
  PPTX_FIND_AREA,
  type PptxFindMatch,
  type PptxFindResult,
  type PptxNotesByPart,
} from "./pptxFindMatches";
import { readPptxNotes } from "./pptxNotesText";
import { usePptxReplace, type PptxFindEdit } from "./usePptxReplace";

const NO_NOTES: PptxNotesByPart = new Map();
const EMPTY_RESULT: PptxFindResult = {
  matches: [],
  perSlide: [],
  perSlideNotes: [],
  truncated: false,
};
const NO_PARAGRAPHS: readonly string[] = [];

interface UsePptxFindOptions {
  model: PptxModel | null;
  /** 当前文件字节（打开 / 保存后变化）：备注从这里读。 */
  baseDataUrl: string | null;
  currentSlideIndex: number;
  goToSlide: (index: number) => void;
  /** 编辑器根节点（带 data-office-editor）：快捷键挂在这里，关闭时焦点还到里面。 */
  rootRef: RefObject<HTMLElement | null>;
  /** 改模型并记一步撤销（history.edit）；不传就没有替换。 */
  edit?: PptxFindEdit;
  /** 撤销栈忙或正在保存：替换按钮禁用。 */
  editBusy?: boolean;
}

/** 备注只在查找条第一次打开后才读，文件字节变了再读。 */
function usePptxNotes(model: PptxModel | null, dataUrl: string | null, active: boolean) {
  const [notes, setNotes] = useState<{ key: string; notes: PptxNotesByPart } | null>(null);
  const parts = useMemo(() => model?.slides.map((slide) => slide.partName) ?? [], [model]);
  const partsKey = parts.join("|");
  const key = dataUrl ? `${dataUrl.length}:${dataUrl.slice(-64)}:${partsKey}` : "";
  const loadedKey = notes?.key;
  useEffect(() => {
    if (!active || !dataUrl || loadedKey === key) return;
    let cancelled = false;
    readPptxNotes(dataUrl, partsKey ? partsKey.split("|") : [])
      .catch(() => NO_NOTES)
      .then((next) => {
        if (!cancelled) setNotes({ key, notes: next });
      });
    return () => {
      cancelled = true;
    };
  }, [active, dataUrl, key, loadedKey, partsKey]);
  return notes?.notes ?? NO_NOTES;
}

export function usePptxFind({
  model,
  baseDataUrl,
  currentSlideIndex,
  goToSlide,
  rootRef,
  edit,
  editBusy = false,
}: UsePptxFindOptions) {
  const { t } = useTranslation("editor");
  const state = useOfficeFindState();
  const notes = usePptxNotes(model, baseDataUrl, state.open);
  const settledModel = useDebouncedValue(model, OFFICE_FIND_RECOUNT_DEBOUNCE_MS);
  const { settled } = state;

  const result = useMemo(
    () =>
      settled && settledModel
        ? collectPptxFindMatches(settledModel, notes, settled.query, settled.options)
        : EMPTY_RESULT,
    [settled, settledModel, notes],
  );
  const [currentIndex, setCurrentIndex] = useState(-1);
  /** 每次跳转加一：高亮层据此把当前命中滚进视口。 */
  const [revealNonce, setRevealNonce] = useState(0);
  const lastQuery = useRef<OfficeFindQuery | null>(null);
  /** 替换当前一个之后：重数完定到这个序号（越界就回到第一个）。 */
  const pendingIndex = useRef<number | null>(null);
  const slideRef = useRef(currentSlideIndex);
  slideRef.current = currentSlideIndex;

  const reveal = useCallback(
    (match: PptxFindMatch | undefined) => {
      if (!match) return;
      if (match.slideIndex !== slideRef.current) goToSlide(match.slideIndex);
      setRevealNonce((value) => value + 1);
    },
    [goToSlide],
  );

  useEffect(() => {
    const { matches } = result;
    if (!sameFindQuery(lastQuery.current, settled)) {
      lastQuery.current = settled;
      const index = firstMatchFrom(matches, slideRef.current);
      setCurrentIndex(index);
      reveal(matches[index]);
      return;
    }
    const pending = pendingIndex.current;
    if (pending !== null) {
      pendingIndex.current = null;
      const index = matches.length === 0 ? -1 : pending < matches.length ? pending : 0;
      setCurrentIndex(index);
      reveal(matches[index]);
      return;
    }
    setCurrentIndex((index) => (index < 0 ? index : Math.min(index, matches.length - 1)));
  }, [result, settled, reveal]);

  const step = useCallback(
    (delta: 1 | -1) => {
      const { matches } = result;
      if (matches.length === 0) return;
      const from =
        currentIndex < 0 ? firstMatchFrom(matches, slideRef.current) - delta : currentIndex;
      const next = (from + delta + matches.length) % matches.length;
      setCurrentIndex(next);
      reveal(matches[next]);
    },
    [result, currentIndex, reveal],
  );
  const onNext = useCallback(() => step(1), [step]);
  const onPrev = useCallback(() => step(-1), [step]);
  const { setOpen } = state;
  const onClose = useCallback(() => {
    const editor = officeEditorOf(rootRef.current);
    setOpen(false);
    focusOfficeEditorHome(editor);
  }, [rootRef, setOpen]);

  const current = currentIndex >= 0 ? (result.matches[currentIndex] ?? null) : null;
  const busy = state.pending || (state.open && settledModel !== model);
  const total = capCount(result.matches.length);
  const counter: OfficeFindBarProps["counter"] = state.empty
    ? null
    : result.matches.length === 0
      ? busy
        ? null
        : "none"
      : {
          current: currentIndex + 1,
          total: total.total,
          truncated: total.truncated || result.truncated,
        };

  const replace = usePptxReplace({
    edit,
    settled,
    current,
    currentIndex,
    hasMatches: result.matches.length > 0,
    busy: busy || editBusy,
    fallbackSlide: currentSlideIndex,
    onReplacedOne: (index) => {
      pendingIndex.current = index;
    },
  });
  const { openWith } = state;
  const { expand: expandReplace } = replace;
  const onOpenReplace = useCallback(
    (prefill: string | null) => {
      openWith(prefill);
      expandReplace();
    },
    [openWith, expandReplace],
  );

  useOfficeFindHotkeys(rootRef, {
    open: state.open,
    onOpen: openWith,
    onOpenReplace: edit ? onOpenReplace : undefined,
    onNext,
    onPrev,
    disabled: !model,
  });

  const bar: OfficeFindBarProps = {
    open: state.open,
    query: state.query,
    onQueryChange: state.setQuery,
    matchCase: state.matchCase,
    wholeWord: state.wholeWord,
    onToggleMatchCase: state.toggleMatchCase,
    onToggleWholeWord: state.toggleWholeWord,
    counter,
    busy,
    locationLabel: current?.area === PPTX_FIND_AREA.NOTES ? t("office.find.location.notes") : null,
    focusRequest: state.focusRequest,
    onNext,
    onPrev,
    onClose,
    replace: replace.props
      ? {
          ...replace.props,
          toggleShortcut: isMacPlatform() ? null : OFFICE_FIND_KEY_HINT_OPEN_REPLACE,
        }
      : undefined,
  };

  const notesOf = useCallback(
    (slideIndex: number) => {
      const part = model?.slides[slideIndex]?.partName;
      return (part && notes.get(part)) || NO_PARAGRAPHS;
    },
    [model, notes],
  );

  return {
    bar,
    open: state.open,
    /** 某页备注的段落（只读）。 */
    notesOf,
    /** 高亮用的查找参数（防抖后）；查找条关着为 null。 */
    settled,
    result,
    current,
    revealNonce,
  };
}

export type PptxFindController = ReturnType<typeof usePptxFind>;
