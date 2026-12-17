// @vitest-environment jsdom
/**
 * 连续来源行合组：默认收起、点击展开 / 收起、当前项落在组里自动展开、显式收起时组行高亮、
 * 换对话清空展开态、展开后成员的右键菜单、组行的渲染次数与悬停提示。
 */
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ITEM_TEST_ID,
  activeRows,
  labelOf,
  peerQ,
  plainQ,
  renderNav,
  translate,
} from "../../features/chat/question-nav/__fixtures__/questionNavHarness";
import {
  NAV_GROUP_LABEL_KEY,
  NAV_GROUP_TEST_ID,
} from "../../features/chat/question-nav/navVirtualConstants";
import type { UserQuestionAnchor } from "./useQuestionNav";

const h = vi.hoisted(() => ({ groupRenders: 0 }));
const GROUP_LABEL_KEYS = new Set<string>(Object.values(NAV_GROUP_LABEL_KEY));

// 组行每次渲染恰调一次组标签文案：拿它数组行的重渲。
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, string | number>) => {
      if (GROUP_LABEL_KEYS.has(key)) h.groupRenders += 1;
      return translate(key, vars);
    },
  }),
}));
vi.mock("../../features/chat/question-nav/useNavThreadTitles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/chat/question-nav/useNavThreadTitles")>()),
  useNavThreadTitles: (ids: readonly string[]) => new Map(ids.map((id) => [id, "UB 会话"])),
}));
vi.mock("../../features/peer-inbox/peerMessages", () => ({ openPeerThread: vi.fn() }));
vi.mock("../../stores/subAgentTabActions", () => ({ openSubAgentTab: vi.fn() }));
vi.mock("./messageText", () => ({ copyText: vi.fn() }));

/** 0 普通、1..3 来信（组 ×3）、4 普通、5..6 子代理（组 ×2）、7 普通、8 来信 + 9 子代理（混合组 ×2）、10 普通。 */
const QUESTIONS: UserQuestionAnchor[] = [
  plainQ(0),
  peerQ(1),
  peerQ(2),
  peerQ(3),
  plainQ(4),
  peerQ(5, "subagent"),
  peerQ(6, "subagent"),
  plainQ(7),
  peerQ(8),
  peerQ(9, "subagent"),
  plainQ(10),
];

function groups(): HTMLElement[] {
  return screen.getAllByTestId(NAV_GROUP_TEST_ID);
}

function sourceLabels(): string[] {
  return screen
    .getAllByTestId(ITEM_TEST_ID)
    .filter((el) => el.hasAttribute("data-source"))
    .map(labelOf);
}

beforeEach(() => {
  h.groupRenders = 0;
});

describe("ChatQuestionNav 来源组", () => {
  it("默认收起：每段连续来源只剩一行组行，按来源区分标签", () => {
    renderNav(QUESTIONS, 0);
    expect(groups().map(labelOf)).toEqual(["↘ 来信 ×3", "◆ 子代理结论 ×2", "↘ 外来消息 ×2"]);
    expect(groups().map((el) => el.dataset.source)).toEqual(["peer", "subagent", "mixed"]);
    expect(groups().every((el) => el.getAttribute("aria-expanded") === "false")).toBe(true);
    expect(screen.getAllByTestId(ITEM_TEST_ID).map(labelOf)).toEqual([
      "问题 0",
      "问题 4",
      "问题 7",
      "问题 10",
    ]);
  });

  it("点击组行展开，再点收起；窗口尾部的行不被卸载重挂", () => {
    renderNav(QUESTIONS, 0);
    const tail = groups()[2];
    fireEvent.click(groups()[0]);
    expect(groups()[0]).toHaveAttribute("aria-expanded", "true");
    expect(sourceLabels()).toEqual(["来信 1", "来信 2", "来信 3"]);
    expect(groups()[2]).toBe(tail);
    fireEvent.click(groups()[0]);
    expect(groups()[0]).toHaveAttribute("aria-expanded", "false");
    expect(screen.getAllByTestId(ITEM_TEST_ID).filter((el) => el.dataset.source)).toHaveLength(0);
  });

  it("当前项落在组里自动展开并高亮那一行，离开后回到收起", () => {
    const { nav, update } = renderNav(QUESTIONS, 0);
    update(QUESTIONS, 2);
    expect(groups()[0]).toHaveAttribute("aria-expanded", "true");
    expect(groups()[0]).not.toHaveClass("is-active");
    expect(activeRows(nav).map(labelOf)).toEqual(["来信 2"]);
    update(QUESTIONS, 4);
    expect(groups()[0]).toHaveAttribute("aria-expanded", "false");
    expect(activeRows(nav).map(labelOf)).toEqual(["问题 4"]);
  });

  it("当前项在组里时用户收起：组行带 is-active，代替看不见的当前行", () => {
    const { nav, update } = renderNav(QUESTIONS, 0);
    update(QUESTIONS, 6);
    fireEvent.click(groups()[1]);
    expect(groups()[1]).toHaveAttribute("aria-expanded", "false");
    expect(activeRows(nav)).toEqual([groups()[1]]);
  });

  it("同一对话追加问题时保留展开态，换到别的对话时清空", () => {
    const { update } = renderNav(QUESTIONS, 0);
    fireEvent.click(groups()[0]);
    update([...QUESTIONS, plainQ(11)], 0);
    expect(groups()[0]).toHaveAttribute("aria-expanded", "true");
    const other = QUESTIONS.map((q) => ({ ...q, turnId: `other-${q.turnId}` }));
    update(other, 0);
    expect(groups()[0]).toHaveAttribute("aria-expanded", "false");
  });

  it("展开后组内成员的右键菜单照常可用：跳到这一轮按真实序号", () => {
    const { scrollToQuestion } = renderNav(QUESTIONS, 0);
    fireEvent.click(groups()[0]);
    const member = screen.getAllByTestId(ITEM_TEST_ID).find((el) => labelOf(el) === "来信 2")!;
    fireEvent.contextMenu(member, { clientX: 10, clientY: 20 });
    const menu = screen.getByTestId("question-nav-menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "跳到这一轮" }));
    expect(scrollToQuestion).toHaveBeenLastCalledWith(2);
  });

  it("收起的组行：悬停与组外的当前项变化都不重渲它，只有自己的展开态变了才重渲", () => {
    const { update } = renderNav(QUESTIONS, 0);
    expect(h.groupRenders).toBe(3);
    h.groupRenders = 0;
    for (const el of [...screen.getAllByTestId(ITEM_TEST_ID), ...groups()]) {
      fireEvent.mouseEnter(el);
    }
    for (const idx of [4, 7, 10, 0]) update(QUESTIONS, idx);
    expect(h.groupRenders).toBe(0);
    update(QUESTIONS, 2);
    expect(h.groupRenders).toBe(1);
  });

  it("悬停组行的提示随展开态切换", () => {
    renderNav(QUESTIONS, 0);
    fireEvent.mouseEnter(groups()[0]);
    expect(screen.getByRole("tooltip")).toHaveTextContent("连续 3 条外来消息，点击展开");
    fireEvent.click(groups()[0]);
    fireEvent.mouseEnter(groups()[0]);
    expect(screen.getByRole("tooltip")).toHaveTextContent("连续 3 条外来消息，点击收起");
  });
});
