// @vitest-environment jsdom
/**
 * 问题导航渲染止血（0.4.5）的渲染计数：悬停不重渲任何行、当前项变化只重渲新旧两行、
 * 父组件同 props 重渲时导航整体不重渲、时间格式器每个 locale 只建一次。
 *
 * 计数方式：每种行在每次渲染里恰好调用一次某个依赖，把这个依赖换成计数包装——
 * 普通行调 `isUserSteerTurnId`，来信行调 `t("questionNav.peerChip")`（标题改由导航层
 * useNavThreadTitles 统一订阅后行里不再调 `useLiveThreadTitle`），子代理行调
 * `isBackgroundTaskEntry`；导航本身与来源行都调 `useTranslation`。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatQuestionNav } from "./ChatQuestionNav";
import type { UserQuestionAnchor } from "./useQuestionNav";

const h = vi.hoisted(() => ({
  counts: { plain: 0, peer: 0, subagent: 0, translations: 0 },
  locale: "zh-CN",
}));

const DICT: Record<string, string> = {
  "peer.untitled": "未命名对话",
  "questionNav.peerChip": "↘ 来信 · {{name}}",
  "questionNav.peerTip": "来信 · {{name}} · {{time}}",
  "questionNav.peerTipNoTime": "来信 · {{name}}",
  "questionNav.subagentChipKind": "◆ 子代理 · {{kind}}",
  "questionNav.subagentTip": "子代理 · {{name}} · {{time}}",
  "questionNav.subagentTipNoTime": "子代理 · {{name}}",
  "modelSwitch.label": "{{from}} → {{to}}",
  "modelSwitch.hint": "点击跳到切换处",
};
const PEER_ROW_PROBE_KEY = "questionNav.peerChip";
const translate = (key: string, vars?: Record<string, string>) => {
  if (key === PEER_ROW_PROBE_KEY) h.counts.peer += 1;
  return (DICT[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => vars?.[name] ?? "");
};

vi.mock("react-i18next", () => ({
  useTranslation: () => {
    h.counts.translations += 1;
    return { t: translate };
  },
}));
vi.mock("../../features/chat/question-nav/useNavThreadTitles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/chat/question-nav/useNavThreadTitles")>()),
  useNavThreadTitles: (ids: readonly string[]) => new Map(ids.map((id) => [id, "UB 会话"])),
}));
vi.mock("../../entities/chat/userSteer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../entities/chat/userSteer")>();
  return {
    ...actual,
    isUserSteerTurnId: (turnId: string) => {
      h.counts.plain += 1;
      return actual.isUserSteerTurnId(turnId);
    },
  };
});
vi.mock("../../features/chat/question-nav/questionSource", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../features/chat/question-nav/questionSource")>();
  return {
    ...actual,
    isBackgroundTaskEntry: (name: string | undefined) => {
      h.counts.subagent += 1;
      return actual.isBackgroundTaskEntry(name);
    },
  };
});
vi.mock("../../i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../i18n")>()),
  getLocale: () => h.locale,
}));
vi.mock("../../features/peer-inbox/peerMessages", () => ({ openPeerThread: vi.fn() }));
vi.mock("../../stores/subAgentTabActions", () => ({ openSubAgentTab: vi.fn() }));
vi.mock("./messageText", () => ({ copyText: vi.fn() }));

const SOURCE_AT = Date.UTC(2026, 10, 9, 4, 39);
const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
const OriginalDateTimeFormat = Intl.DateTimeFormat;

/**
 * 行序：0 普通、1 普通、2 普通（上方有模型切换行）、3 来信、4 普通、5 子代理、6 普通。
 * 4 打断连续的来源行，免得合成组行：这里只测单行的 memo（组行见 ChatQuestionNav.groups.test）。
 */
const QUESTIONS: UserQuestionAnchor[] = [
  { turnId: "u0", content: "第一问", modelKey: "m-a" },
  { turnId: "u1", content: "第二问", modelKey: "m-a" },
  { turnId: "u2", content: "第三问", modelKey: "m-b" },
  { turnId: "u3", content: "部署完成", source: "peer", peerFromThreadId: "t-ub" },
  { turnId: "u3b", content: "插在两条来源之间的普通问题" },
  { turnId: "u4", content: "结论", source: "subagent", workerId: "w1", workerName: "operator" },
  { turnId: "u5", content: "第六问" },
];

function resetCounts() {
  h.counts = { plain: 0, peer: 0, subagent: 0, translations: 0 };
}

function rowCounts() {
  const { plain, peer, subagent } = h.counts;
  return { plain, peer, subagent };
}

function renderNav(questions: UserQuestionAnchor[], activeIdx = 0) {
  const navRef: { current: HTMLDivElement | null } = { current: null };
  const scrollContainerRef = { current: null };
  const view = (idx: number, scrollToQuestion: (idx: number) => void) => (
    <div className="sd-anchorWrap">
      <ChatQuestionNav
        questions={questions}
        activeIdx={idx}
        navRef={navRef}
        scrollToQuestion={scrollToQuestion}
        scrollContainerRef={scrollContainerRef}
      />
    </div>
  );
  const firstJump = vi.fn();
  const utils = render(view(activeIdx, firstJump));
  let jump: (idx: number) => void = firstJump;
  return {
    ...utils,
    nav: navRef.current!,
    setActive: (idx: number) => utils.rerender(view(idx, jump)),
    setJump: (next: (idx: number) => void, idx = activeIdx) => {
      jump = next;
      utils.rerender(view(idx, next));
    },
  };
}

/** 统计 Intl.DateTimeFormat 按 locale 被 new 的次数。 */
function countDateTimeFormats(created: string[]) {
  class CountingDateTimeFormat extends OriginalDateTimeFormat {
    constructor(locales?: string, options?: Intl.DateTimeFormatOptions) {
      super(locales, options);
      created.push(String(locales));
    }
  }
  Object.defineProperty(Intl, "DateTimeFormat", {
    configurable: true,
    writable: true,
    value: CountingDateTimeFormat,
  });
}

beforeEach(() => {
  h.locale = "zh-CN";
  resetCounts();
});

afterEach(() => {
  Object.defineProperty(Intl, "DateTimeFormat", {
    configurable: true,
    writable: true,
    value: OriginalDateTimeFormat,
  });
});

describe("ChatQuestionNav 渲染计数", () => {
  it("首次渲染每行各渲染一次（计数口径校验）", () => {
    renderNav(QUESTIONS);
    expect(rowCounts()).toEqual({ plain: 5, peer: 1, subagent: 1 });
  });

  it("悬停各行与 mouseleave：只有一份预览卡在 nav 外，任何行都不重渲", () => {
    const { nav } = renderNav(QUESTIONS);
    resetCounts();
    const items = screen.getAllByTestId("question-nav-item");
    fireEvent.mouseEnter(items[1]);
    expect(screen.getByRole("tooltip")).toHaveTextContent("第二问");
    fireEvent.mouseEnter(screen.getByTestId("question-nav-model-switch"));
    expect(screen.getByRole("tooltip")).toHaveTextContent("m-a → m-b");
    fireEvent.mouseEnter(items[3]);
    // fixture 不带 sourceAt：首行走 peerTipNoTime，正文接在换行后（toHaveTextContent 把换行归一成空格）。
    expect(screen.getByRole("tooltip")).toHaveTextContent("来信 · UB 会话 部署完成");
    fireEvent.mouseEnter(items[5]);
    expect(screen.getByRole("tooltip")).toHaveTextContent("子代理 · operator 结论");
    const tips = screen.getAllByRole("tooltip");
    expect(tips).toHaveLength(1);
    expect(nav.contains(tips[0])).toBe(false);
    expect(tips[0].parentElement).toBe(nav.parentElement);
    expect(nav.querySelector(".sd-questionNav-tip")).toBeNull();
    fireEvent.mouseLeave(nav);
    expect(screen.queryByRole("tooltip")).toBeNull();
    // 导航本身也没重渲（它是唯一调 useTranslation 且会被悬停牵动的组件）。
    expect(h.counts).toEqual({ plain: 0, peer: 0, subagent: 0, translations: 0 });
  });

  it("当前项变化只重渲新旧两行", () => {
    const { setActive } = renderNav(QUESTIONS, 0);
    resetCounts();
    setActive(3);
    expect(rowCounts()).toEqual({ plain: 1, peer: 1, subagent: 0 });
    resetCounts();
    setActive(5);
    expect(rowCounts()).toEqual({ plain: 0, peer: 1, subagent: 1 });
    resetCounts();
    setActive(6);
    expect(rowCounts()).toEqual({ plain: 1, peer: 0, subagent: 1 });
    const items = screen.getAllByTestId("question-nav-item");
    expect(items[6]).toHaveClass("is-active");
    expect(items.filter((item) => item.classList.contains("is-active"))).toHaveLength(1);
  });

  it("父组件（模拟 ChatMessageList）以相同 props 重渲时导航与各行都不重渲", () => {
    const navRef = { current: null as HTMLDivElement | null };
    const scrollContainerRef = { current: null };
    const scrollToQuestion = vi.fn();
    function Parent() {
      const [tick, setTick] = useState(0);
      return (
        <div className="sd-anchorWrap">
          <button type="button" onClick={() => setTick((n) => n + 1)}>{`tick-${tick}`}</button>
          <ChatQuestionNav
            questions={QUESTIONS}
            activeIdx={1}
            navRef={navRef}
            scrollToQuestion={scrollToQuestion}
            scrollContainerRef={scrollContainerRef}
          />
        </div>
      );
    }
    render(<Parent />);
    resetCounts();
    act(() => screen.getByText("tick-0").click());
    act(() => screen.getByText("tick-1").click());
    expect(screen.getByText("tick-2")).toBeInTheDocument();
    expect(h.counts).toEqual({ plain: 0, peer: 0, subagent: 0, translations: 0 });
  });

  it("跳转函数换新时行不重渲，点击仍调用最新的跳转函数（不拿旧闭包）", () => {
    const { setJump } = renderNav(QUESTIONS, 0);
    const latest = vi.fn();
    resetCounts();
    setJump(latest);
    expect(rowCounts()).toEqual({ plain: 0, peer: 0, subagent: 0 });
    const items = screen.getAllByTestId("question-nav-item");
    fireEvent.click(items[2]);
    expect(latest).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByTestId("question-nav-model-switch"));
    expect(latest).toHaveBeenLastCalledWith(2, "modelSwitch");
    fireEvent.click(items[3]);
    expect(latest).toHaveBeenLastCalledWith(3);
  });

  it("时间格式器每个 locale 只构造一次，输出与直接格式化一致", () => {
    const expected = (locale: string) =>
      new OriginalDateTimeFormat(locale, TIME_OPTIONS).format(new Date(SOURCE_AT));
    const timed = QUESTIONS.map((question) =>
      question.source ? { ...question, sourceAt: SOURCE_AT } : question,
    );
    const many = [...timed, ...timed.slice(3, 6).map((q, i) => ({ ...q, turnId: `x${i}` }))];
    const created: string[] = [];
    countDateTimeFormats(created);
    h.locale = "fr-FR";
    const first = renderNav(many, 0);
    for (const idx of [3, 5, 7, 9, 0]) first.setActive(idx);
    fireEvent.mouseEnter(screen.getAllByTestId("question-nav-item")[3]);
    expect(screen.getByRole("tooltip")).toHaveTextContent(`来信 · UB 会话 · ${expected("fr-FR")}`);
    first.unmount();
    h.locale = "de-DE";
    renderNav(many, 0);
    fireEvent.mouseEnter(screen.getAllByTestId("question-nav-item")[5]);
    expect(screen.getByRole("tooltip")).toHaveTextContent(`· ${expected("de-DE")}`);
    expect(created.filter((locale) => locale === "fr-FR")).toHaveLength(1);
    expect(created.filter((locale) => locale === "de-DE")).toHaveLength(1);
  });
});
