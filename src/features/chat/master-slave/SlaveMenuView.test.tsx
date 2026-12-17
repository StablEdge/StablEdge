import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { useChatStore } from "../../../stores/chatStore";
import { initialChatGroups } from "../../../stores/chatActions/chatGroupActions";
import { useThreadLinkStore } from "./threadLinkStore";
import { useCapsuleStore } from "./capsuleStore";
import { useQuestionStore } from "./question/questionStore";
import { makeQuestion } from "./question/questionTestFixtures";
import { SLAVE_MENU_ACTIVE_CLASS } from "./constants";
import { TabsHarness } from "./slaveMenuTestHarness";
import { linkGroup } from "./slaveMenuTestLayout";

/** 标签组单一外框（用户 11-03 A）与「协作对话」下拉的新视觉。 */

vi.mock("./question/useMasterPendingCount", () => ({
  useMasterPendingCount: (masterId: string) =>
    useQuestionStore.getState().byMaster[masterId]?.pendingCount ?? 0,
}));
const invokeCmd = vi.fn((cmd: string) =>
  Promise.resolve(cmd === CMD.THREAD_LINK_LIST ? [linkGroup({ s2: "error" })] : undefined),
);
vi.mock("../../../platform/invoke", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/invoke")>(
    "../../../platform/invoke",
  );
  return {
    ...actual,
    invokeCmd: (cmd: string) => invokeCmd(cmd),
    invokeCommand: (cmd: string) => invokeCmd(cmd),
  };
});
vi.mock("../../../platform/listen", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/listen")>(
    "../../../platform/listen",
  );
  return { ...actual, listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)) };
});

/** 自带底色或边框的 class（hover / aria-expanded 状态下的除外）。 */
const OWN_FILL = /(^|\s)(bg-|border(\s|$|-))/;

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useChatStore.setState({
    _loaded: true,
    threads: ["m", "s1", "s2", "x"].map((id) => ({
      id,
      title: `对话 ${id}`,
      createdAt: 1,
      updatedAt: 1,
      workspaceUuid: null,
    })),
    openTabIds: ["x", "m", "s1"],
    activeThreadId: "s1",
    ...initialChatGroups(),
    streamingByThread: {},
    completedUnreadThreadIds: [],
    segmentsByThread: {},
    subagentTabs: {},
  });
  useThreadLinkStore.setState({
    groups: { m: linkGroup({ s2: "error" }) },
    loaded: true,
    notice: null,
  });
  useCapsuleStore.setState({ records: {} });
  useQuestionStore.setState({
    byMaster: {
      m: {
        questions: [makeQuestion({ source_thread_id: "s2", source_kind: "slave_agent" })],
        pendingCount: 1,
        loaded: true,
      },
    },
  });
});

function tabEl(container: HTMLElement, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-workspace-tab-id="${id}"]`)!;
}

describe("标签组是一个整体", () => {
  it("▾ 在组外框内部，自身没有底色和边框；组内未选中标签不画自己的底色", () => {
    const { container } = render(<TabsHarness />);
    const capsule = screen.getByTestId("master-capsule");
    const trigger = screen.getByTestId("capsule-slave-menu");
    expect(capsule).toContainElement(trigger);
    expect(capsule).toHaveClass("bg-surface-elevated", "rounded-lg");
    const ownTriggerClasses = trigger.className
      .split(/\s+/)
      .filter((cls) => !cls.includes(":"))
      .join(" ");
    expect(ownTriggerClasses).not.toMatch(OWN_FILL);
    expect(trigger).toHaveClass("hover:bg-surface-hover", "aria-expanded:bg-surface-hover");
    expect(trigger).toHaveClass("h-6");

    const master = tabEl(container, "m");
    expect(capsule).toContainElement(master);
    expect(master).not.toHaveClass("bg-surface-elevated");
  });

  it("组内选中的标签用普通选中标签的高亮；组外未选中标签保留自己的底色", () => {
    const { container } = render(<TabsHarness />);
    const selected = tabEl(container, "s1");
    expect(screen.getByTestId("master-capsule")).toContainElement(selected);
    expect(selected).toHaveClass("bg-surface-active", "text-fg");

    const plainIdle = tabEl(container, "x");
    expect(plainIdle).toHaveClass("bg-surface-elevated", "text-fg-muted");
    expect(plainIdle).not.toHaveClass("bg-surface-active");
  });

  it("组外普通标签选中时同样是 bg-surface-active", () => {
    useChatStore.setState({ activeThreadId: "x" });
    const { container } = render(<TabsHarness />);
    expect(tabEl(container, "x")).toHaveClass("bg-surface-active", "text-fg");
  });
});

describe("协作对话下拉", () => {
  async function openMenu() {
    await userEvent.setup().click(screen.getByTestId("capsule-slave-menu"));
    return screen.findByTestId("slave-menu");
  }

  it("顶部小标题「协作对话」右侧显示数量；底部是拖动提示", async () => {
    render(<TabsHarness />);
    const menu = await openMenu();
    const header = within(menu).getByTestId("slave-menu-header");
    expect(header).toHaveTextContent("子对话");
    expect(within(header).getByTestId("slave-menu-count")).toHaveTextContent("2");
    expect(within(menu).getByTestId("slave-menu-drag-hint")).toHaveTextContent(
      "把子对话拖到标签栏或对话区打开",
    );
    expect(menu.style.minWidth).toContain("16.5rem");
  });

  it("每行依次是状态点、标题、待答数、状态 chip；没打开的 muted，当前行高亮，整行 grab 无手柄", async () => {
    render(<TabsHarness />);
    await openMenu();
    const [first, second] = screen.getAllByTestId("slave-menu-item");
    expect(first.dataset.slaveId).toBe("s2");
    const parts = Array.from(first.children).map(
      (el) => (el as HTMLElement).dataset.testid ?? (el as HTMLElement).dataset.tone,
    );
    expect(parts).toEqual([
      "error",
      "slave-menu-item-title",
      "question-pending-count",
      "slave-menu-item-chip",
    ]);
    const chip = within(first).getByTestId("slave-menu-item-chip");
    expect(chip).toHaveTextContent("报错");
    expect(chip).toHaveClass("bg-chat-status-bad-soft", "text-chat-status-bad");
    expect(within(first).getByTestId("slave-menu-item-title")).toHaveClass("text-fg-muted");
    expect(first).toHaveClass("cursor-grab");
    expect(first).not.toHaveAttribute("aria-current");

    expect(second.dataset.slaveId).toBe("s1");
    expect(second).toHaveAttribute("aria-current", "true");
    for (const cls of SLAVE_MENU_ACTIVE_CLASS.split(" ")) expect(second).toHaveClass(cls);
    expect(within(second).getByTestId("slave-menu-item-title")).not.toHaveClass("text-fg-muted");
    expect(within(second).getByTestId("slave-menu-item-chip")).toHaveTextContent("空闲");
  });

  it("操作顺序：全部在左栏展开、固定展开（开关）、分隔线、解除全部协作（danger）", async () => {
    render(<TabsHarness />);
    const menu = await openMenu();
    const tail = Array.from(menu.querySelectorAll("[role]"))
      .map((el) => (el as HTMLElement).dataset.testid ?? el.getAttribute("role"))
      .filter((id) => id !== "slave-menu-item" && id !== "menu");
    expect(tail).toEqual([
      "separator",
      "slave-menu-expand-sidebar",
      "slave-menu-pin-expand",
      "separator",
      "slave-menu-unlink-all",
    ]);
    const pin = screen.getByTestId("slave-menu-pin-expand");
    expect(pin).toHaveAttribute("role", "menuitemcheckbox");
    expect(pin).toHaveAttribute("aria-checked", "false");
    expect(within(pin).queryByTestId("slave-menu-pin-check")).not.toBeInTheDocument();
    expect(screen.getByTestId("slave-menu-unlink-all")).toHaveClass(
      "text-danger",
      "hover:bg-danger-soft",
    );
  });

  it("固定展开开着时文案不变、右侧显示 ✓", async () => {
    useCapsuleStore.setState({ records: { m: { expanded: true } } });
    render(<TabsHarness />);
    await openMenu();
    const pin = screen.getByTestId("slave-menu-pin-expand");
    expect(pin).toHaveTextContent("固定展开");
    expect(pin).toHaveAttribute("aria-checked", "true");
    expect(within(pin).getByTestId("slave-menu-pin-check")).toBeInTheDocument();
  });
});
