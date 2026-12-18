import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useModelStore } from "../../stores/modelStore";
import { questionModelSwitches } from "./modelSwitch";
import { maxScrollTop } from "./chatScrollLogic";
import type { QuestionNavTarget, UserQuestionAnchor } from "./useQuestionNav";
import {
  QUESTION_ATTACHMENT_KIND,
  formatQuestionNavLabel,
  questionNavLabelParts,
} from "../../features/chat/question-nav/questionNavLabel";
import {
  useNavPlacement,
  type NavRowGeometry,
} from "../../features/chat/question-nav/useNavPlacement";
import type { QuestionNavRowCallbacks } from "../../features/chat/question-nav/QuestionNavRow";
import {
  groupRowTop,
  navContentHeight,
  navItemBox,
} from "../../features/chat/question-nav/navRowLayout";
import { useGroupToggleAnchor } from "../../features/chat/question-nav/useGroupToggleAnchor";
import { renderNavRow, type NavRowViewContext } from "../../features/chat/question-nav/navRowView";
import { NavSpacer } from "../../features/chat/question-nav/NavSpacer";
import { useNavRowModel } from "../../features/chat/question-nav/useNavRowModel";
import { useNavVirtualRows } from "../../features/chat/question-nav/useNavVirtualRows";
import { useNavWatchdog } from "../../features/chat/question-nav/navWatchdog";
import {
  referencedThreadIds,
  useNavThreadTitles,
} from "../../features/chat/question-nav/useNavThreadTitles";
import {
  QuestionNavTip,
  type NavTipHandle,
  type NavTipState,
} from "../../features/chat/question-nav/QuestionNavTip";
import { useQuestionNavMenu } from "../../features/chat/question-nav/useQuestionNavMenu";
import {
  QuestionNavBusy,
  navBusyRect,
  type NavBusyRect,
} from "../../features/chat/question-nav/QuestionNavBusy";
import { TabContextMenu } from "../../shared/ui/TabContextMenu";

const RTL_DIRECTION = "rtl";
const MODEL_SWITCH_TARGET: QuestionNavTarget = "modelSwitch";
const WHEEL_LINE_PX = 16;
/** 导航内容比可视高度多出这么多才算"自身可滚"。 */
const NAV_SCROLLABLE_EPSILON = 1;

/** 按悬停条目与导航的实测 rect 算预览卡锚点。 */
function tipAnchor(
  text: string,
  element: HTMLElement,
  nav: HTMLElement | null,
  source: boolean,
): NavTipState {
  const rect = element.getBoundingClientRect();
  const navRect = nav?.getBoundingClientRect() ?? rect;
  // 导航贴在行内起始侧（index.css 用 inset-inline-start），RTL 下自动落到右边、向左展开。
  const rtl = nav ? getComputedStyle(nav).direction === RTL_DIRECTION : false;
  return {
    text,
    anchorTop: rect.top,
    anchorBottom: rect.bottom,
    navStart: rtl ? window.innerWidth - navRect.right : navRect.left,
    rtl,
    source,
  };
}

/**
 * 父组件（ChatMessageList）每次重渲都会走到这里：memo 后只有问题列表、当前项或回调换了才重渲；
 * 行再各自 memo，当前项变化只重渲新旧两行，悬停只重渲预览卡。
 *
 * 只渲染可视窗口里的行（useNavVirtualRows），窗口外用上下占位撑开；量高、reveal 按行几何算。
 * 连续的来源行合成一行组行（useNavRowModel）。
 */
export const ChatQuestionNav = memo(function ChatQuestionNav({
  questions,
  activeIdx,
  navRef,
  scrollToQuestion,
  scrollContainerRef,
}: {
  questions: UserQuestionAnchor[];
  activeIdx: number;
  navRef: React.RefObject<HTMLDivElement | null>;
  /** 跳到未挂载的问题时返回 Promise，定位落定后兑现；期间导航显示加载层。 */
  scrollToQuestion: (idx: number, target?: QuestionNavTarget) => Promise<void> | void;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation("chat");
  const { menu, openFromEvent, close: closeMenu } = useQuestionNavMenu();
  const tipHandle = useRef<NavTipHandle | null>(null);
  // 行回调经 ref 转发到最新的跳转函数：回调引用不变，行不因它重渲，也不会拿到旧闭包。
  const scrollToQuestionRef = useRef(scrollToQuestion);
  useLayoutEffect(() => {
    scrollToQuestionRef.current = scrollToQuestion;
  }, [scrollToQuestion]);
  const models = useModelStore((s) => s.models);
  const switches = useMemo(() => questionModelSwitches(questions), [questions]);
  const modelName = useCallback(
    (key: string) => models.find((model) => model.key === key)?.displayName || key,
    [models],
  );
  const labelTags = useMemo(
    () => ({
      [QUESTION_ATTACHMENT_KIND.IMAGE]: t("message.questionNavImage"),
      [QUESTION_ATTACHMENT_KIND.FILE]: t("message.questionNavAttachment"),
    }),
    [t],
  );
  // 来信方标题在这里订阅一次再按行传字符串：store 每个 token 的开销与来信行数无关。
  const peerThreadIds = useMemo(() => referencedThreadIds(questions), [questions]);
  const threadTitles = useNavThreadTitles(peerThreadIds);
  const emptyLabel = t("message.emptyContent");
  // 摘要只为进入过窗口的行算，缓存到问题列表换新。
  const labelOf = useMemo(() => {
    const cache = new Map<number, string>();
    return (idx: number) => {
      let label = cache.get(idx);
      if (label === undefined) {
        const parts = questionNavLabelParts(questions[idx].content);
        label = formatQuestionNavLabel(parts, labelTags, emptyLabel);
        cache.set(idx, label);
      }
      return label;
    };
  }, [emptyLabel, labelTags, questions]);
  const switchText = useCallback<NavRowViewContext["switchText"]>(
    (idx) => {
      const change = switches.get(questions[idx].turnId);
      if (!change) return null;
      const label = t("modelSwitch.label", {
        from: modelName(change.from),
        to: modelName(change.to),
      });
      return { to: modelName(change.to), label, tip: `${label}\n${t("modelSwitch.hint")}` };
    },
    [modelName, questions, switches, t],
  );
  const hideTip = useCallback(() => tipHandle.current?.hide(), []);
  const [busyRect, setBusyRect] = useState<NavBusyRect | null>(null);
  const busyTokenRef = useRef(0);
  // 只有要等补页的跳转才返回 Promise：盖加载层直到它兑现；新跳转顶替旧的时，旧的兑现不撤新层。
  const showBusyUntil = useCallback(
    (settled: Promise<void> | void) => {
      const nav = navRef.current;
      if (!settled || !nav) return;
      const token = ++busyTokenRef.current;
      tipHandle.current?.hide();
      setBusyRect(navBusyRect(nav));
      void settled.then(() => {
        if (busyTokenRef.current === token) setBusyRect(null);
      });
    },
    [navRef],
  );
  const rowCallbacks = useMemo<QuestionNavRowCallbacks>(
    () => ({
      onJump: (idx) => showBusyUntil(scrollToQuestionRef.current(idx)),
      onJumpSwitch: (idx) => showBusyUntil(scrollToQuestionRef.current(idx, MODEL_SWITCH_TARGET)),
      onHover: (text, element, source = false) =>
        tipHandle.current?.show(tipAnchor(text, element, navRef.current, source)),
      onMenu: (event, entries) => {
        tipHandle.current?.hide();
        openFromEvent(event, entries);
      },
    }),
    [navRef, openFromEvent, showBusyUntil],
  );

  // 问题列表内容不变时保持引用（useQuestionNav），换新即行数 / 行种类 / 分隔行可能变了；
  // 行布局另随组的展开 / 收起换新，当前项在同一布局内变化只做 reveal。
  const { layout, toggleGroup } = useNavRowModel(questions, switches, activeIdx);
  // 点组行展开 / 收起：钉住被点的组行，不把导航拽回远处的当前项（见 useGroupToggleAnchor）。
  const groupToggle = useGroupToggleAnchor(navRef, layout, toggleGroup);
  const virtual = useNavVirtualRows(navRef, layout);
  const { syncScrollTop, scrollTo } = virtual;
  const geometry = useMemo<NavRowGeometry>(
    () => ({
      rowHeights: layout.heights,
      itemBox: (idx) => navItemBox(layout, idx),
      contentHeight: navContentHeight(layout),
      scrollTo,
      groupTop: (groupId) => groupRowTop(layout, groupId),
    }),
    [layout, scrollTo],
  );
  useNavPlacement(navRef, activeIdx, layout, geometry, groupToggle.anchorRef);
  useNavWatchdog(navRef, {
    activeIdx,
    questions: questions.length,
    rows: layout.rows.length,
    start: virtual.start,
    end: virtual.end,
  });

  // 悬停中的行可能随新列表被替换或挤走，预览卡不能残留在旧位置。
  useEffect(() => {
    hideTip();
  }, [hideTip, questions]);

  const onNavScroll = useCallback(() => {
    hideTip();
    const nav = navRef.current;
    if (nav) syncScrollTop(nav.scrollTop);
  }, [hideTip, navRef, syncScrollTop]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;

    // 导航放不下时滚轮只滚导航：滚到头也不转给对话，否则同一次手势的余量（触控板惯性尤甚）
    // 会把对话带着滚走；`overscroll-behavior: contain` 挡住原生滚动链。放得下则一律转给对话。
    const forwardWheel = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return;
      if (nav.scrollHeight - nav.clientHeight > NAV_SCROLLABLE_EPSILON) {
        hideTip();
        return;
      }
      const scrollBox = scrollContainerRef.current;
      if (!scrollBox) return;
      event.preventDefault();
      // 导航与列表是兄弟节点。先让贴底控制器记下这次手势，再滚动，否则下次出字会拉回底部。
      const { deltaX, deltaY, deltaMode } = event;
      scrollBox.dispatchEvent(new WheelEvent("wheel", { deltaX, deltaY, deltaMode }));
      const deltaScale =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? WHEEL_LINE_PX
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? scrollBox.clientHeight
            : 1;
      const target = scrollBox.scrollTop + deltaY * deltaScale;
      scrollBox.scrollTop = Math.max(0, Math.min(maxScrollTop(scrollBox), target));
    };

    nav.addEventListener("wheel", forwardWheel, { passive: false });
    return () => nav.removeEventListener("wheel", forwardWheel);
  }, [hideTip, navRef, scrollContainerRef]);

  const rowContext: NavRowViewContext = {
    questions,
    activeIdx,
    labelOf,
    switchText,
    callbacks: rowCallbacks,
    threadTitles,
    toggleGroup: groupToggle.toggle,
  };

  return (
    <>
      <nav
        ref={navRef}
        className={busyRect ? "sd-questionNav is-busy" : "sd-questionNav"}
        aria-label={t("message.questionNav")}
        aria-busy={busyRect ? true : undefined}
        onMouseLeave={hideTip}
        onScroll={onNavScroll}
      >
        <NavSpacer height={virtual.before} />
        {layout.rows.slice(virtual.start, virtual.end).map((row) => renderNavRow(row, rowContext))}
        <NavSpacer height={virtual.after} />
      </nav>
      {/* 整个导航只有这一张预览卡，与 nav 同级（fixed + z-index 60 高于 nav 的 10），见 QuestionNavTip。 */}
      <QuestionNavTip handleRef={tipHandle} />
      {busyRect && <QuestionNavBusy rect={busyRect} label={t("questionNav.loading")} />}
      <TabContextMenu
        anchor={menu.anchor}
        entries={menu.entries}
        onClose={closeMenu}
        testId="question-nav-menu"
      />
    </>
  );
});
