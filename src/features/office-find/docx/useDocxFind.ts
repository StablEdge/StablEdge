/**
 * Word 编辑器的查找：按页面 DOM 数命中，打字 / 撤销 / 重新分页后 DOM 一变就防抖重数；
 * 高亮登记到 CSS Custom Highlight，跳转只滚动、不移动光标、不改视图设置。
 *
 * - 改了查找词或选项：定位到视口顶端之后的第一个命中。
 * - 当前命中在批注卡里：给那张卡加描边；在没显示出来的批注里：弹出那一张（见 DocxFindCommentPopup）。
 * - 关闭：当前命中在正文里就设成选区，否则焦点回编辑器（见 docxFindSelection）。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import type { DocxComment } from "../../../generated/commands";
import { buildCommentThreads } from "../../office-docx/ui/review/docxReviewModel";
import type { DocxFindReplacing } from "../../office-docx/model/docxReplaceTypes";
import type { DocxSelectionController } from "../../office-docx/selection/docxSelectionTypes";
import { officeEditorOf } from "../../office-save/officeEditorFocus";
import { FIND_REPAINT_OBSERVER_OPTIONS } from "../../conversation-find/constants";
import { clearOwnerFindRanges, setOwnerFindRanges } from "../../conversation-find/findHighlights";
import { OFFICE_EDITOR_ATTR } from "../../office-save/constants";
import {
  OFFICE_FIND_HIGHLIGHT_OWNER_PREFIX,
  OFFICE_FIND_KEY_HINT_OPEN_REPLACE,
  OFFICE_FIND_RECOUNT_DEBOUNCE_MS,
} from "../constants";
import type { OfficeFindBarProps } from "../OfficeFindBar";
import { capCount } from "../officeFindMatch";
import { isMacPlatform, useOfficeFindHotkeys } from "../useOfficeFindHotkeys";
import { sameFindQuery, useOfficeFindState, type OfficeFindQuery } from "../useOfficeFindState";
import {
  DOCX_FIND_AREA,
  EMPTY_DOCX_FIND_SCAN,
  firstMatchInView,
  scanDocxFind,
  type DocxFindArea,
  type DocxFindMatch,
} from "./docxFindScan";
import { handOffDocxFindClose } from "./docxFindSelection";
import { useDocxFindReveal } from "./useDocxFindReveal";
import { useDocxReplace } from "./useDocxReplace";

/** 当前命中所在的批注卡上的标记（描边样式见 docxFind.css）。 */
export const DOCX_FIND_CURRENT_CARD_ATTR = "data-office-find-current-card";
const COMMENT_CARD_ATTR = "data-docx-comment-thread";

const LOCATION_KEY: Partial<Record<DocxFindArea, string>> = {
  [DOCX_FIND_AREA.HEADER]: "office.find.location.header",
  [DOCX_FIND_AREA.FOOTER]: "office.find.location.footer",
  [DOCX_FIND_AREA.COMMENT]: "office.find.location.comment",
  [DOCX_FIND_AREA.REVISION]: "office.find.location.deleted",
};

interface UseDocxFindOptions {
  comments: DocxComment[] | null | undefined;
  scrollRootRef: RefObject<HTMLElement | null>;
  /** 区分同时打开的多个编辑器（分屏）。 */
  ownerKey: string;
  /** 文档内容变了（编辑、撤销、重新载入）：滚动区之外的变化也要重数。 */
  contentVersion: unknown;
  /** 跨段选区控制口：关闭时把当前命中设成选区；没有就只还焦点。 */
  selection?: DocxSelectionController | null;
  /** 替换口（编辑器的 review.replacing）；没有就不显示替换、不接 Ctrl+H。 */
  replacing?: DocxFindReplacing | null;
}

export function useDocxFind({
  comments,
  scrollRootRef,
  ownerKey,
  contentVersion,
  selection = null,
  replacing = null,
}: UseDocxFindOptions) {
  const { t } = useTranslation("editor");
  const state = useOfficeFindState();
  const { settled } = state;
  const owner = `${OFFICE_FIND_HIGHLIGHT_OWNER_PREFIX}${ownerKey}:docx`;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const rootRef = useMemo<RefObject<HTMLElement | null>>(
    () => ({ current: anchor?.closest<HTMLElement>(`[${OFFICE_EDITOR_ATTR}]`) ?? null }),
    [anchor],
  );
  const threads = useMemo(() => buildCommentThreads(comments), [comments]);

  // DOM 变了（打字、重新分页、批注栏重排）就防抖重数；高亮不改 DOM，不会触发自己。
  const [domVersion, setDomVersion] = useState(0);
  const [recounting, setRecounting] = useState(false);
  useEffect(() => {
    const scroller = scrollRootRef.current;
    if (!settled || !scroller) return;
    let timer = 0;
    const observer = new MutationObserver(() => {
      setRecounting(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(
        () => setDomVersion((value) => value + 1),
        OFFICE_FIND_RECOUNT_DEBOUNCE_MS,
      );
    });
    observer.observe(scroller, FIND_REPAINT_OBSERVER_OPTIONS);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [settled, scrollRootRef, contentVersion]);

  const [scan, setScan] = useState(EMPTY_DOCX_FIND_SCAN);
  useLayoutEffect(() => {
    const scroller = scrollRootRef.current;
    setRecounting(false);
    setScan(
      settled && scroller
        ? scanDocxFind(scroller, threads, settled.query, settled.options)
        : EMPTY_DOCX_FIND_SCAN,
    );
  }, [settled, threads, domVersion, contentVersion, scrollRootRef]);

  const [currentIndex, setCurrentIndex] = useState(-1);
  const [revealNonce, setRevealNonce] = useState(0);
  const lastQuery = useRef<OfficeFindQuery | null>(null);
  /** 替换了当前一个：重数完定到这个序号（超出就回到第一个）。 */
  const pendingIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    const pending = pendingIndex.current;
    if (pending !== null && sameFindQuery(lastQuery.current, settled)) {
      pendingIndex.current = null;
      const total = scan.matches.length;
      setCurrentIndex(total === 0 ? -1 : pending % total);
      if (total > 0) setRevealNonce((value) => value + 1);
      return;
    }
    if (!sameFindQuery(lastQuery.current, settled)) {
      lastQuery.current = settled;
      const index = firstMatchInView(scan, scrollRootRef.current?.scrollTop ?? 0);
      setCurrentIndex(index);
      if (index >= 0) setRevealNonce((value) => value + 1);
      return;
    }
    setCurrentIndex((index) => (index < 0 ? index : Math.min(index, scan.matches.length - 1)));
  }, [scan, settled, scrollRootRef]);

  const current: DocxFindMatch | null =
    currentIndex >= 0 ? (scan.matches[currentIndex] ?? null) : null;

  // 高亮：画在页面上的命中全登记，当前命中单独一层；没显示出来的批注由弹出卡自己画。
  useLayoutEffect(() => {
    const domMatches = scan.matches.flatMap((match) => (match.kind === "dom" ? [match.range] : []));
    if (domMatches.length === 0) {
      clearOwnerFindRanges(owner);
      return;
    }
    const currentRange = current?.kind === "dom" ? current.range : null;
    setOwnerFindRanges(owner, {
      matches: domMatches.filter((range) => range !== currentRange),
      current: currentRange,
    });
  }, [owner, scan, current]);
  useEffect(() => () => clearOwnerFindRanges(owner), [owner]);

  // 当前命中所在的批注卡描边（只加一个 data 属性，不改卡片组件）。
  const currentCardId =
    current?.area === DOCX_FIND_AREA.COMMENT && current.kind === "dom" ? current.threadId : null;
  useEffect(() => {
    const scroller = scrollRootRef.current;
    if (!currentCardId || !scroller) return;
    const cards = Array.from(scroller.querySelectorAll(`[${COMMENT_CARD_ATTR}]`)).filter(
      (card) => card.getAttribute(COMMENT_CARD_ATTR) === currentCardId,
    );
    cards.forEach((card) => card.setAttribute(DOCX_FIND_CURRENT_CARD_ATTR, ""));
    return () => cards.forEach((card) => card.removeAttribute(DOCX_FIND_CURRENT_CARD_ATTR));
  }, [currentCardId, scan, scrollRootRef]);

  const currentRef = useDocxFindReveal(scrollRootRef, current, revealNonce);

  const step = useCallback(
    (delta: 1 | -1) => {
      const total = scan.matches.length;
      if (total === 0) return;
      const from =
        currentIndex < 0
          ? firstMatchInView(scan, scrollRootRef.current?.scrollTop ?? 0) - delta
          : currentIndex;
      setCurrentIndex((from + delta + total) % total);
      setRevealNonce((value) => value + 1);
    },
    [scan, currentIndex, scrollRootRef],
  );
  const onNext = useCallback(() => step(1), [step]);
  const onPrev = useCallback(() => step(-1), [step]);
  const { setOpen } = state;
  const onClose = useCallback(() => {
    const editor = officeEditorOf(rootRef.current);
    const match = currentRef.current;
    setOpen(false);
    handOffDocxFindClose(editor, selection, match);
  }, [rootRef, currentRef, setOpen, selection]);

  const busy = state.pending || recounting;
  const replace = useDocxReplace({
    replacing,
    settled,
    hasMatches: scan.matches.length > 0,
    current,
    currentIndex,
    busy,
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
    onOpenReplace: replacing ? onOpenReplace : undefined,
    onNext,
    onPrev,
  });

  const total = capCount(scan.matches.length);
  const counter: OfficeFindBarProps["counter"] = state.empty
    ? null
    : scan.matches.length === 0
      ? busy
        ? null
        : "none"
      : {
          current: currentIndex + 1,
          total: total.total,
          truncated: total.truncated || scan.truncated,
        };
  const locationKey = current ? LOCATION_KEY[current.area] : undefined;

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
    locationLabel: locationKey ? t(locationKey) : null,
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

  const popupThread =
    current?.kind === "hidden-comment"
      ? (threads.find((thread) => thread.id === current.threadId) ?? null)
      : null;

  return {
    bar,
    open: state.open,
    settled,
    scan,
    current,
    currentIndex,
    revealNonce,
    popupThread,
    /** 挂在查找层的锚点上：借它找到编辑器根节点（快捷键范围、关闭后还焦点）。 */
    anchorRef: setAnchor,
  };
}

export type DocxFindController = ReturnType<typeof useDocxFind>;
