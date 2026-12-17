// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatQuestionNav } from "./ChatQuestionNav";
import type { UserQuestionAnchor } from "./useQuestionNav";
import {
  NAV_EDGE_GAP,
  NAV_EXPANDED_WIDTH,
  TIP_GAP,
  TIP_VIEWPORT_INLINE_MARGIN,
  TIP_VIEWPORT_MARGIN,
} from "../../features/chat/question-nav/navPlacement";
import {
  CICD_WAKE_ENTRY_NAME,
  TERMINAL_WAKE_ENTRY_NAME,
} from "../../features/chat/question-nav/questionSource";

const { liveTitles, openPeerThread, openSubAgentTab, copyText } = vi.hoisted(() => ({
  liveTitles: new Map<string, string>(),
  openPeerThread: vi.fn(),
  openSubAgentTab: vi.fn(),
  copyText: vi.fn(),
}));

const DICT: Record<string, string> = {
  "message.questionNav": "问题提纲",
  "message.emptyContent": "(空)",
  "message.questionNavImage": "[图片]",
  "message.questionNavAttachment": "[附件]",
  "peer.untitled": "未命名对话",
  "questionNav.peerChip": "↘ 来信 · {{name}}",
  "questionNav.subagentChip": "◆ 子代理 · {{kind}} · {{title}}",
  "questionNav.subagentChipKind": "◆ 子代理 · {{kind}}",
  "questionNav.subagentChipGeneric": "◆ 子代理结论",
  "questionNav.peerTip": "来信 · {{name}} · {{time}}",
  "questionNav.peerTipNoTime": "来信 · {{name}}",
  "questionNav.subagentTip": "子代理 · {{name}} · {{time}}",
  "questionNav.subagentTipNoTime": "子代理 · {{name}}",
  "questionNav.subagentGeneric": "子代理结论",
  "questionNav.menu.openThread": "打开「{{name}}」对话",
  "questionNav.menu.openSubagent": "打开子代理标签",
  "questionNav.menu.jump": "跳到这一轮",
  "questionNav.menu.copyId": "复制对话 ID",
  "questionNav.menu.threadDeleted": "对话已删除",
  "questionNav.menu.threadUnknown": "缺少来源对话",
  "questionNav.menu.subagentMissing": "缺少子代理标识",
  "questionNav.menu.backgroundTaskNoTab": "后台任务没有子代理标签",
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, string>) =>
      (DICT[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => vars?.[name] ?? ""),
  }),
}));

vi.mock("../../features/chat/question-nav/useNavThreadTitles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/chat/question-nav/useNavThreadTitles")>()),
  useNavThreadTitles: () => liveTitles,
}));
vi.mock("../../features/peer-inbox/peerMessages", () => ({ openPeerThread }));
vi.mock("../../stores/subAgentTabActions", () => ({ openSubAgentTab }));
vi.mock("./messageText", () => ({ copyText }));

const TIP_HEIGHT = 120;
const VIEWPORT_HEIGHT = 600;
const TIP_WIDTH = 280;
const NAV_LEFT = 240;
const NAV_COLLAPSED_WIDTH = 22;
const originalInnerHeight = window.innerHeight;
const originalInnerWidth = window.innerWidth;

function rect(top: number, bottom: number, left = 0, right = 0): DOMRect {
  const size = { height: bottom - top, left, right, width: right - left, x: left, y: top };
  return { top, bottom, ...size } as DOMRect;
}

/** 给预览卡实测尺寸（jsdom 不排版），并把导航摆在给定的左缘。 */
function mockTipLayout(nav: HTMLElement, viewportWidth: number, navLeft = NAV_LEFT) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: viewportWidth });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: VIEWPORT_HEIGHT });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("sd-questionNav-tip") ? TIP_HEIGHT : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("sd-questionNav-tip") ? TIP_WIDTH : 0;
  });
  vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(
    rect(100, 400, navLeft, navLeft + NAV_COLLAPSED_WIDTH),
  );
}

function renderNav(questions: UserQuestionAnchor[], activeIdx = 0, scrollToQuestion = vi.fn()) {
  const navRef: { current: HTMLDivElement | null } = { current: null };
  const utils = render(
    <div data-testid="wrap" className="sd-anchorWrap">
      <ChatQuestionNav
        questions={questions}
        activeIdx={activeIdx}
        navRef={navRef}
        scrollToQuestion={scrollToQuestion}
        scrollContainerRef={{ current: null }}
      />
    </div>,
  );
  return { ...utils, nav: navRef.current!, wrap: screen.getByTestId("wrap") };
}

function menuItem(name: RegExp | string) {
  return within(screen.getByTestId("question-nav-menu")).getByRole("menuitem", { name });
}

afterEach(() => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: originalInnerHeight });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
  liveTitles.clear();
  openPeerThread.mockReset();
  openSubAgentTab.mockReset();
  copyText.mockReset();
  vi.restoreAllMocks();
});

describe("ChatQuestionNav", () => {
  it("标题去掉内联标记，图片 / 附件前加标签，正文为空时只显示标签", () => {
    renderNav([
      { turnId: "u1", content: "<file:tf-1|image.png|C:\\image.png> 这张图是什么" },
      { turnId: "u2", content: "<file:tf-2|a.pdf|D:\\a.pdf>" },
      { turnId: "u3", content: "<ref:src/a.ts|1-3> 解释一下" },
    ]);
    const items = screen.getAllByTestId("question-nav-item");
    expect(items[0]).toHaveTextContent("[图片] 这张图是什么");
    expect(items[1]).toHaveTextContent(/^\[附件\]$/);
    expect(items[2]).toHaveTextContent(/^解释一下$/);
    expect(document.body.textContent).not.toContain("<file:");
  });

  it("来信轮保留在导航里，单独成一种标签行：中性胶囊 + 空心圆刻度，提示首行写来源", () => {
    liveTitles.set("t-ub", "UB 会话");
    renderNav([
      { turnId: "u1", content: "普通问题" },
      {
        turnId: "u2",
        content: "部署完成",
        source: "peer",
        peerFromThreadId: "t-ub",
        peerFromTitle: "旧标题",
      },
    ]);
    const items = screen.getAllByTestId("question-nav-item");
    expect(items).toHaveLength(2);
    expect(items[0]).not.toHaveAttribute("data-source");
    expect(items[0]).not.toHaveClass("is-peer");
    expect(items[1]).toHaveAttribute("data-source", "peer");
    expect(items[1]).toHaveClass("is-peer");
    expect(screen.getAllByTestId("question-nav-chip")).toHaveLength(1);
    expect(screen.getByTestId("question-nav-chip")).toHaveTextContent("↘ 来信 · UB 会话");
    expect(items[1]).toHaveAttribute("aria-label", "来信 · UB 会话 部署完成");
    fireEvent.mouseEnter(items[1]);
    expect(screen.getByRole("tooltip")).toHaveTextContent("来信 · UB 会话");
    expect(document.querySelector(".sd-questionNav-tipText.is-source")).not.toBeNull();
  });

  it("旧字段 fromPeer 仍按来信行画，取不到标题时用未命名对话", () => {
    renderNav([
      { turnId: "u1", content: "a" },
      { turnId: "u2", content: "b", fromPeer: true },
    ]);
    expect(screen.getByTestId("question-nav-chip")).toHaveTextContent("↘ 来信 · 未命名对话");
  });

  it("子代理结论行：胶囊写类型与任务，缺字段时逐级退化", () => {
    renderNav([
      { turnId: "u1", content: "a" },
      {
        turnId: "u2",
        content: "结论",
        source: "subagent",
        workerId: "w1",
        workerName: "researcher",
        workerTitle: "盘点 DAB",
      },
      { turnId: "u3", content: "x", source: "subagent", workerName: "operator" },
      { turnId: "u4", content: "", source: "subagent" },
    ]);
    fireEvent.click(screen.getByTestId("question-nav-group"));
    const items = screen.getAllByTestId("question-nav-item");
    expect(items[1]).toHaveClass("is-subagent");
    expect(items[1]).toHaveAttribute("data-source", "subagent");
    const chips = screen.getAllByTestId("question-nav-chip").map((chip) => chip.textContent);
    expect(chips).toEqual([
      "◆ 子代理 · researcher · 盘点 DAB",
      "◆ 子代理 · operator",
      "◆ 子代理结论",
    ]);
    expect(items[3]).toHaveAttribute("aria-label", "子代理 · 子代理结论");
  });

  it("普通问题行不开右键菜单", () => {
    renderNav([
      { turnId: "u1", content: "a" },
      { turnId: "u2", content: "b" },
    ]);
    fireEvent.contextMenu(screen.getAllByTestId("question-nav-item")[0]);
    expect(screen.queryByTestId("question-nav-menu")).toBeNull();
  });

  it("来信行右键：打开来源对话 / 跳到这一轮 / 复制对话 ID", () => {
    liveTitles.set("t-ub", "UB 会话");
    const scrollToQuestion = vi.fn();
    renderNav(
      [
        { turnId: "u1", content: "a" },
        { turnId: "u2", content: "b", source: "peer", peerFromThreadId: "t-ub" },
      ],
      0,
      scrollToQuestion,
    );
    const row = screen.getAllByTestId("question-nav-item")[1];
    fireEvent.contextMenu(row, { clientX: 10, clientY: 20 });
    fireEvent.click(menuItem("打开「UB 会话」对话"));
    expect(openPeerThread).toHaveBeenCalledWith("t-ub");

    fireEvent.contextMenu(row, { clientX: 10, clientY: 20 });
    fireEvent.click(menuItem("跳到这一轮"));
    expect(scrollToQuestion).toHaveBeenCalledWith(1);

    fireEvent.contextMenu(row, { clientX: 10, clientY: 20 });
    fireEvent.click(menuItem("复制对话 ID"));
    expect(copyText).toHaveBeenCalledWith("t-ub");
  });

  it("来源对话已删除时「打开」置灰并注明原因", () => {
    renderNav([
      { turnId: "u1", content: "a" },
      {
        turnId: "u2",
        content: "b",
        source: "peer",
        peerFromThreadId: "t-gone",
        peerFromTitle: "旧会话",
      },
    ]);
    fireEvent.contextMenu(screen.getAllByTestId("question-nav-item")[1], {
      clientX: 1,
      clientY: 1,
    });
    const open = menuItem(/打开「旧会话」对话/);
    expect(open).toBeDisabled();
    expect(open).toHaveTextContent("对话已删除");
    expect(menuItem("复制对话 ID")).not.toBeDisabled();
  });

  it("子代理行右键打开标签；没有 worker 标识时置灰并注明原因", () => {
    renderNav([
      { turnId: "u1", content: "a" },
      { turnId: "u2", content: "b", source: "subagent", workerId: "w1", workerTitle: "任务" },
      { turnId: "u3", content: "c", source: "subagent" },
    ]);
    fireEvent.click(screen.getByTestId("question-nav-group"));
    const rows = screen.getAllByTestId("question-nav-item");
    fireEvent.contextMenu(rows[1], { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("打开子代理标签"));
    expect(openSubAgentTab).toHaveBeenCalledWith("w1", "任务", undefined);

    fireEvent.contextMenu(rows[2], { clientX: 1, clientY: 1 });
    const open = menuItem(/打开子代理标签/);
    expect(open).toBeDisabled();
    expect(open).toHaveTextContent("缺少子代理标识");
  });

  it("终端 / CI 后台等待的结论行：「打开子代理标签」置灰并注明没有标签", () => {
    renderNav([
      { turnId: "u1", content: "a" },
      {
        turnId: "u2",
        content: "b",
        source: "subagent",
        workerId: "c1",
        workerName: TERMINAL_WAKE_ENTRY_NAME,
      },
      {
        turnId: "u3",
        content: "c",
        source: "subagent",
        workerId: "c2",
        workerName: CICD_WAKE_ENTRY_NAME,
      },
    ]);
    fireEvent.click(screen.getByTestId("question-nav-group"));
    const rows = screen.getAllByTestId("question-nav-item");
    for (const row of [rows[1], rows[2]]) {
      fireEvent.contextMenu(row, { clientX: 1, clientY: 1 });
      const open = menuItem(/打开子代理标签/);
      expect(open).toBeDisabled();
      expect(open).toHaveTextContent("后台任务没有子代理标签");
      fireEvent.click(menuItem("跳到这一轮"));
    }
    expect(openSubAgentTab).not.toHaveBeenCalled();
  });

  it("窗口很矮：按容器实测 rect 扣掉输入框高度写 max-height", () => {
    const { nav, wrap } = renderNav([
      { turnId: "u1", content: "a" },
      { turnId: "u2", content: "b" },
    ]);
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 300 });
    vi.spyOn(wrap, "getBoundingClientRect").mockReturnValue(rect(0, 300));
    // jsdom 的 getComputedStyle 不保证解析自定义属性，直接给出输入框让位的实测值。
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      getPropertyValue: (name: string) => (name === "--chat-composer-inset" ? "120px" : ""),
    } as CSSStyleDeclaration);
    fireEvent.mouseEnter(wrap);
    const bandTop = NAV_EDGE_GAP;
    const bandBottom = 300 - 120 - NAV_EDGE_GAP;
    expect(nav.style.maxHeight).toBe(`${bandBottom - bandTop}px`);
    expect(Number.parseFloat(nav.style.top)).toBeGreaterThanOrEqual(bandTop);
  });

  it("打开时把当前轮滚到导航可见范围内", () => {
    const questions = Array.from({ length: 30 }, (_, index) => ({
      turnId: `u${index}`,
      content: `问题 ${index}`,
    }));
    const { nav, wrap } = renderNav(questions, 25);
    const items = screen.getAllByTestId("question-nav-item");
    Object.defineProperty(items[25], "offsetTop", { configurable: true, value: 600 });
    Object.defineProperty(items[25], "offsetHeight", { configurable: true, value: 22 });
    Object.defineProperty(nav, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(nav, "scrollTop", { configurable: true, writable: true, value: 0 });
    fireEvent.mouseEnter(wrap);
    expect(nav.scrollTop).toBeGreaterThan(600 + 22 - 200);
  });

  it("预览很长且条目靠近窗口底部：卡片按实测高度上移，不越过窗口下边，正文走行数截断", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: VIEWPORT_HEIGHT });
    const offsetHeight = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains("sd-questionNav-tip") ? TIP_HEIGHT : 0;
      });
    renderNav([
      { turnId: "u1", content: "短" },
      { turnId: "u2", content: "很长的问题 ".repeat(80) },
    ]);
    const items = screen.getAllByTestId("question-nav-item");
    vi.spyOn(items[1], "getBoundingClientRect").mockReturnValue(rect(578, 600));
    fireEvent.mouseEnter(items[1]);
    const tip = screen.getByRole("tooltip");
    expect(tip.style.top).toBe(`${VIEWPORT_HEIGHT - TIP_VIEWPORT_MARGIN - TIP_HEIGHT}px`);
    expect(tip.style.visibility).toBe("");
    expect(tip.querySelector(".sd-questionNav-tipText")).not.toBeNull();
    offsetHeight.mockRestore();
  });

  it("预览卡用 left 定位，落在导航展开后的右侧", () => {
    const { nav } = renderNav([
      { turnId: "u1", content: "第一问" },
      { turnId: "u2", content: "第二问" },
    ]);
    mockTipLayout(nav, 1200);
    const items = screen.getAllByTestId("question-nav-item");
    vi.spyOn(items[0], "getBoundingClientRect").mockReturnValue(rect(200, 222, NAV_LEFT, 260));
    fireEvent.mouseEnter(items[0]);
    const tip = screen.getByRole("tooltip");
    expect(tip.style.right).toBe("");
    expect(tip.style.left).toBe(`${NAV_LEFT + NAV_EXPANDED_WIDTH + TIP_GAP}px`);
    expect(Number.parseFloat(tip.style.left)).toBeGreaterThan(NAV_LEFT + NAV_EXPANDED_WIDTH);
    expect(tip.style.visibility).toBe("");
  });

  it("窗口太窄时预览卡向左夹回窗口内，靠近上边时 top 也夹回", () => {
    const viewportWidth = 600;
    const { nav } = renderNav([
      { turnId: "u1", content: "第一问" },
      { turnId: "u2", content: "第二问" },
    ]);
    mockTipLayout(nav, viewportWidth);
    const items = screen.getAllByTestId("question-nav-item");
    vi.spyOn(items[0], "getBoundingClientRect").mockReturnValue(rect(0, 22, NAV_LEFT, 260));
    fireEvent.mouseEnter(items[0]);
    const tip = screen.getByRole("tooltip");
    expect(tip.style.left).toBe(`${viewportWidth - TIP_VIEWPORT_INLINE_MARGIN - TIP_WIDTH}px`);
    expect(tip.style.top).toBe(`${TIP_VIEWPORT_MARGIN}px`);
  });

  it("RTL 下预览卡改用 right，按导航距右边的距离向左弹出", () => {
    const viewportWidth = 1200;
    const { nav } = renderNav([
      { turnId: "u1", content: "第一问" },
      { turnId: "u2", content: "第二问" },
    ]);
    nav.style.direction = "rtl";
    // RTL 下导航贴在消息区右缘：距右边的距离即 NAV_LEFT 的镜像。
    const navRight = viewportWidth - NAV_LEFT;
    mockTipLayout(nav, viewportWidth, navRight - NAV_COLLAPSED_WIDTH);
    fireEvent.mouseEnter(screen.getAllByTestId("question-nav-item")[0]);
    const tip = screen.getByRole("tooltip");
    expect(tip.style.left).toBe("");
    expect(tip.style.right).toBe(`${NAV_LEFT + NAV_EXPANDED_WIDTH + TIP_GAP}px`);
    expect(viewportWidth - navRight).toBe(NAV_LEFT);
  });

  it("收起态每行都带刻度，当前条 is-active；展开靠 :hover，不切换 class", () => {
    const { nav, wrap } = renderNav(
      [
        { turnId: "u1", content: "a" },
        { turnId: "u2", content: "b" },
      ],
      1,
    );
    const items = screen.getAllByTestId("question-nav-item");
    expect(nav).toHaveClass("sd-questionNav");
    expect(items[0]).toHaveClass("sd-questionNav-item");
    expect(items[0]).not.toHaveClass("is-active");
    expect(items[1]).toHaveClass("sd-questionNav-item", "is-active");
    for (const item of items) {
      expect(item.querySelector(".sd-questionNav-label")).not.toBeNull();
      expect(item.querySelector(".sd-questionNav-tick")).not.toBeNull();
    }
    const before = nav.className;
    fireEvent.mouseEnter(wrap);
    fireEvent.mouseEnter(nav);
    expect(nav.className).toBe(before);
  });
});
