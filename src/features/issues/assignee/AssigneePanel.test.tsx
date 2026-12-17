/**
 * 负责人面板（v13 稿 d）：四个类别按稿的顺序、选中的在原位展开；选择先进草稿，按「确定」才回调，
 * 「取消」/ Esc 只关面板；新对话带工作区与模型；已有对话按工作区分组、可搜索、组内先列最近几条。
 * 「同事」的搜索见 `AssigneePanel.colleague.test.tsx`。
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const loadColleagueRoster = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("../../../components/Chat/colleagueDirectory", () => ({ loadColleagueRoster }));

import type { WorkspaceStateResponse } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { useChatStore } from "../../../stores/chatStore";
import { useModelStore } from "../../../stores/modelStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import type { AssigneeValue } from "../assigneeValue";
import { AssigneePanel, type AssigneePanelProps } from "./AssigneePanel";
import {
  assigneeChip,
  cancelPanel,
  checkedKind,
  confirmButton,
  confirmPanel,
  expectPanelClosed,
  kindNames,
  openPanel,
  pickKind,
} from "./assigneePanelTestKit";

const SELF: AssigneeValue = {
  assignee: "self",
  assigneeThread: "",
  reviewer: "human",
  reviewerThread: "",
};

const WORKSPACE_STATE = {
  active_workspace: { uuid: "ws-desk", name: "桌面端" },
  workspaces: [
    { uuid: "ws-desk", name: "桌面端" },
    { uuid: "ws-site", name: "官网" },
  ],
} as unknown as WorkspaceStateResponse;

function thread(id: string, title: string, updatedAt: number, workspaceUuid?: string) {
  return { id, title, updatedAt, workspaceUuid };
}

const THREADS = [
  thread("t-d1", "桌面端对话一", 40, "ws-desk"),
  thread("t-d2", "桌面端对话二", 30, "ws-desk"),
  thread("t-d3", "桌面端对话三", 20, "ws-desk"),
  thread("t-d4", "桌面端对话四", 10, "ws-desk"),
  thread("t-s1", "官网首页", 50, "ws-site"),
  thread("t-x", "零散对话", 5),
];

const onConfirm = vi.fn();
const onCancel = vi.fn();

function renderPanel(props: Partial<AssigneePanelProps> = {}) {
  return render(
    <AssigneePanel value={SELF} onConfirm={onConfirm} onCancel={onCancel} {...props} />,
  );
}

function groupHeads(root: HTMLElement): HTMLElement[] {
  return within(root).getAllByTestId("assignee-panel-group");
}

function select(root: HTMLElement, testId: string): HTMLSelectElement {
  return within(root).getByTestId(testId) as HTMLSelectElement;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  onConfirm.mockReset();
  onCancel.mockReset();
  useChatStore.setState({ threads: THREADS } as never);
  useWorkspaceStore.setState({ state: WORKSPACE_STATE });
  useModelStore.setState({
    models: [
      { key: "m-fast", label: "fast", displayName: "快速模型" },
      { key: "m-deep", label: "deep", displayName: "深度模型" },
    ],
    selectedModelKey: "m-fast",
  });
});

describe("AssigneePanel：类别与确定 / 取消", () => {
  it("四个类别按稿的顺序，打开时选中当前值；chip 标明弹出的是对话框", () => {
    renderPanel();
    const chip = assigneeChip();
    expect(chip.getAttribute("aria-haspopup")).toBe("dialog");
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    const root = openPanel();
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(kindNames(root)).toEqual(["我自己", "Agent · 新对话", "Agent · 已有对话", "同事"]);
    expect(checkedKind(root).textContent).toBe("我自己");
  });

  it("只给 Agent 与我自己两组时没有「同事」", () => {
    renderPanel({ groups: ["agent", "self"] });
    expect(kindNames(openPanel())).toEqual(["我自己", "Agent · 新对话", "Agent · 已有对话"]);
  });

  it("只选不确定：「取消」与 Esc 都只关面板，下次打开按当前值重新起草", async () => {
    renderPanel();
    let root = openPanel();
    pickKind(root, "newThread");
    cancelPanel(root);
    await expectPanelClosed();
    expect(onCancel).toHaveBeenCalledTimes(1);

    root = openPanel();
    expect(checkedKind(root).textContent).toBe("我自己");
    pickKind(root, "existingThread");
    fireEvent.keyDown(checkedKind(root), { key: "Escape" });
    await expectPanelClosed();
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("类别上 ↓ 切到下一个，Enter 即确定", async () => {
    renderPanel();
    const root = openPanel();
    fireEvent.keyDown(checkedKind(root), { key: "ArrowDown" });
    expect(checkedKind(root).textContent).toBe("Agent · 新对话");
    fireEvent.keyDown(checkedKind(root), { key: "End" });
    expect(checkedKind(root).textContent).toBe("同事");
    fireEvent.keyDown(checkedKind(root), { key: "Home" });
    fireEvent.keyDown(checkedKind(root), { key: "ArrowDown" });
    fireEvent.keyDown(checkedKind(root), { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ assignee: "newThread" }));
    await expectPanelClosed();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("挂载即打开，并先选中给定的类别；收起时告诉调用方", async () => {
    const onOpenChange = vi.fn();
    renderPanel({ defaultOpen: true, initialKind: "newThread", onOpenChange });
    const root = screen.getByRole("dialog", { name: "负责人" });
    expect(checkedKind(root).textContent).toBe("Agent · 新对话");
    confirmPanel(root);
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ assignee: "newThread" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await expectPanelClosed();
  });

  it("不能改时 chip 点不开", () => {
    renderPanel({ disabled: true });
    expect(assigneeChip().disabled).toBe(true);
    expect(screen.queryByRole("dialog", { name: "负责人" })).toBeNull();
  });
});

describe("AssigneePanel：Agent · 新对话", () => {
  it("默认放进当前工作区、用默认模型；改了工作区和模型，确定时带上", () => {
    renderPanel();
    const root = openPanel();
    pickKind(root, "newThread");
    const workspace = select(root, "assignee-panel-workspace");
    const model = select(root, "assignee-panel-model");
    expect(workspace.value).toBe("ws-desk");
    expect(Array.from(workspace.options).map((option) => option.text)).toEqual([
      "桌面端",
      "官网",
      "不归入工作区",
    ]);
    expect(model.value).toBe("");
    expect(model.options[0]?.text).toBe("默认 · 快速模型");
    fireEvent.change(workspace, { target: { value: "ws-site" } });
    fireEvent.change(model, { target: { value: "m-deep" } });
    confirmPanel(root);
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        assignee: "newThread",
        workspaceUuid: "ws-site",
        modelKey: "m-deep",
      }),
    );
  });

  it("选「不归入工作区」、模型留默认：两项都传 null", () => {
    renderPanel();
    const root = openPanel();
    pickKind(root, "newThread");
    fireEvent.change(select(root, "assignee-panel-workspace"), { target: { value: "" } });
    confirmPanel(root);
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ assignee: "newThread", workspaceUuid: null, modelKey: null }),
    );
  });

  it("任务相关的对话所在的工作区优先当「当前工作区」", () => {
    renderPanel({ contextThreadIds: ["t-x", "t-s1"] });
    const root = openPanel();
    pickKind(root, "newThread");
    expect(select(root, "assignee-panel-workspace").value).toBe("ws-site");
  });

  it("调用方带不了工作区和模型时（接入待办）不出这两项", () => {
    renderPanel({ newThreadOptions: false });
    const root = openPanel();
    pickKind(root, "newThread");
    expect(within(root).queryByTestId("assignee-panel-workspace")).toBeNull();
    expect(within(root).queryByTestId("assignee-panel-model")).toBeNull();
  });
});

describe("AssigneePanel：Agent · 已有对话", () => {
  it("没选对话时「确定」不可点；选了才回调，且不带工作区与模型", () => {
    renderPanel({ value: { ...SELF, workspaceUuid: "ws-site", modelKey: "m-deep" } });
    const root = openPanel();
    pickKind(root, "existingThread");
    expect(confirmButton(root).disabled).toBe(true);
    fireEvent.click(within(root).getByRole("option", { name: /桌面端对话二/ }));
    expect(confirmButton(root).disabled).toBe(false);
    confirmPanel(root);
    const next = onConfirm.mock.calls[0]?.[0] as AssigneeValue;
    expect(next).toMatchObject({ assignee: "existingThread", assigneeThread: "t-d2" });
    expect(next).not.toHaveProperty("workspaceUuid");
    expect(next).not.toHaveProperty("modelKey");
  });

  it("按工作区分组：当前工作区第一个并展开，其余收起，未归入工作区的排最后", () => {
    renderPanel();
    const root = openPanel();
    pickKind(root, "existingThread");
    const heads = groupHeads(root);
    expect(heads.map((head) => head.textContent)).toEqual([
      "桌面端当前工作区4",
      "官网1",
      "未归入工作区1",
    ]);
    expect(heads.map((head) => head.getAttribute("aria-expanded"))).toEqual([
      "true",
      "false",
      "false",
    ]);
    fireEvent.click(heads[1]!);
    expect(within(root).getByRole("listbox", { name: "官网" })).toBeTruthy();
  });

  it("组内先列最近 3 条，「其余 N 条」点开看全", () => {
    renderPanel();
    const root = openPanel();
    pickKind(root, "existingThread");
    const desk = within(root).getByRole("listbox", { name: "桌面端" });
    expect(Array.from(within(desk).getAllByRole("option"), (o) => o.textContent)).toEqual([
      expect.stringContaining("桌面端对话一"),
      expect.stringContaining("桌面端对话二"),
      expect.stringContaining("桌面端对话三"),
    ]);
    const more = within(root).getByTestId("assignee-panel-more");
    expect(more.textContent).toBe("其余 1 条");
    fireEvent.click(more);
    expect(within(desk).getAllByRole("option")).toHaveLength(4);
    expect(within(root).queryByTestId("assignee-panel-more")).toBeNull();
  });

  it("当前负责的对话排在预览之外：打开就列全并选中它", () => {
    renderPanel({ value: { ...SELF, assignee: "existingThread", assigneeThread: "t-d4" } });
    const root = openPanel();
    expect(checkedKind(root).textContent).toBe("Agent · 已有对话");
    const option = within(root).getByRole("option", { name: /桌面端对话四/ });
    expect(option.getAttribute("aria-selected")).toBe("true");
    expect(confirmButton(root).disabled).toBe(false);
  });

  it("搜索只留标题匹配的对话，匹配到的组都展开；没有匹配时说明", () => {
    renderPanel({ excludeThreadIds: ["t-d1"] });
    const root = openPanel();
    pickKind(root, "existingThread");
    const search = within(root).getByTestId("assignee-panel-thread-search");
    fireEvent.change(search, { target: { value: "对话" } });
    expect(within(root).queryByRole("option", { name: /官网首页/ })).toBeNull();
    // 排除的对话（如来源对话）搜也搜不到。
    expect(within(root).queryByRole("option", { name: /桌面端对话一/ })).toBeNull();
    expect(within(root).getAllByRole("option")).toHaveLength(4);
    fireEvent.change(search, { target: { value: "不存在的标题" } });
    expect(within(root).queryAllByRole("option")).toHaveLength(0);
    expect(within(root).getByText("没有匹配的对话")).toBeTruthy();
  });

  it("一条可交的对话都没有时说明", () => {
    useChatStore.setState({ threads: [] } as never);
    renderPanel();
    const root = openPanel();
    pickKind(root, "existingThread");
    expect(within(root).getByText("还没有可以交给的对话")).toBeTruthy();
  });
});
