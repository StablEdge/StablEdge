/**
 * 负责人面板「同事」（Q175-D6）：选中「同事」才拉同事目录；选了人才能确定，验收人固定本人；
 * 第一页里没有的同事输入关键词后走后端搜索能选中；搜索失败保留第一页并提示；刚派失败的人不出现；
 * 负责的同事已离开企业时 chip 照常显示名字并标注，面板里不再列出、不预选他。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ColleagueFetchResult } from "../../../components/Chat/colleagueMentions";

vi.mock("./constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./constants")>()),
  COLLEAGUE_ASSIGN_ENABLED: true,
}));
const loadColleagueRoster = vi.hoisted(() => vi.fn());
vi.mock("../../../components/Chat/colleagueDirectory", () => ({ loadColleagueRoster }));
const fetchColleagueList = vi.hoisted(() =>
  vi.fn<(keyword: string) => Promise<ColleagueFetchResult>>(),
);
vi.mock("../../../components/Chat/colleagueMentions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../components/Chat/colleagueMentions")>()),
  fetchColleagueList,
}));

import { initI18n } from "../../../i18n";
import { useChatStore } from "../../../stores/chatStore";
import type { AssigneeValue } from "../assigneeValue";
import { AssigneePanel } from "./AssigneePanel";
import {
  assigneeChip,
  checkedKind,
  confirmButton,
  confirmPanel,
  openPanel,
  pickKind,
} from "./assigneePanelTestKit";

const START: AssigneeValue = {
  assignee: "existingThread",
  assigneeThread: "t-doc",
  reviewer: "agent",
  reviewerThread: "t-review",
};
const brief = (uuid: string, name: string) => ({
  user_uuid: uuid,
  company_user_uuid: `c-${uuid}`,
  username: uuid,
  real_name: name,
});

const onConfirm = vi.fn();

/** 打开面板、选「同事」，等第一页同事列出来。 */
async function openColleagues(excludeColleagueUuids?: readonly string[]): Promise<HTMLElement> {
  render(
    <AssigneePanel
      value={START}
      onConfirm={onConfirm}
      excludeColleagueUuids={excludeColleagueUuids}
    />,
  );
  const root = openPanel();
  expect(loadColleagueRoster).not.toHaveBeenCalled();
  pickKind(root, "colleague");
  await within(root).findByRole("option", { name: /张三/ });
  return root;
}

function searchColleagues(root: HTMLElement, keyword: string) {
  fireEvent.change(within(root).getByTestId("assignee-panel-colleague-search"), {
    target: { value: keyword },
  });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  onConfirm.mockReset();
  useChatStore.setState({ threads: [{ id: "t-doc", title: "文档助手", updatedAt: 1 }] } as never);
  loadColleagueRoster.mockReset();
  loadColleagueRoster.mockResolvedValue([brief("u-1", "张三"), brief("u-2", "李四")]);
  fetchColleagueList.mockReset();
});

describe("AssigneePanel：同事", () => {
  it("选中「同事」才拉目录；选了人才能确定，验收人改成本人", async () => {
    const root = await openColleagues();
    expect(screen.getByText("对方接手后做完交你验收")).toBeTruthy();
    expect(confirmButton(root).disabled).toBe(true);
    fireEvent.click(within(root).getByRole("option", { name: /李四/ }));
    confirmPanel(root);
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        // Q-315 起同事值里还带 searchNames（三名混合检索），这里只核身份和显示名。
        colleague: expect.objectContaining({ userUuid: "u-2", display: "李四" }),
        reviewer: "human",
      }),
    );
  });

  it("第一页里没有的同事，搜索后能选中", async () => {
    fetchColleagueList.mockResolvedValue({
      status: "ok",
      items: [brief("u-99", "王五")],
      truncated: false,
    });
    const root = await openColleagues();
    searchColleagues(root, "wang");
    // 后端按拼音等搜出来的，显示名里没有关键词也照样列出。
    fireEvent.click(await within(root).findByRole("option", { name: /王五/ }));
    expect(fetchColleagueList).toHaveBeenCalledWith("wang");
    confirmPanel(root);
    expect(onConfirm).toHaveBeenLastCalledWith(
      expect.objectContaining({
        colleague: expect.objectContaining({ userUuid: "u-99", display: "王五" }),
      }),
    );
  });

  it("搜索失败：保留第一页并提示，不白屏", async () => {
    fetchColleagueList.mockResolvedValue({ status: "failed" });
    const root = await openColleagues();
    searchColleagues(root, "张");
    const alert = await within(root).findByRole("alert");
    expect(alert.textContent).toMatch(/搜索同事没有成功/);
    expect(within(root).getByRole("option", { name: /张三/ })).toBeTruthy();
    await waitFor(() => expect(fetchColleagueList).toHaveBeenCalledTimes(1));
  });

  it("刚派失败的那位不出现在同事里", async () => {
    const root = await openColleagues(["u-2"]);
    expect(within(root).queryByRole("option", { name: /李四/ })).toBeNull();
  });

  it("负责的同事已离开企业：chip 照常显示名字并标注；面板里写明他已离开、不列出也不预选", async () => {
    const value = { ...START, colleague: { userUuid: "u-2", display: "李四" } };
    render(<AssigneePanel value={value} onConfirm={onConfirm} colleagueLeft />);
    const chip = assigneeChip();
    expect(chip.textContent).toContain("李四");
    expect(within(chip).getByTestId("assignee-colleague-left").textContent).toBe("已离开企业");
    expect(chip.getAttribute("aria-label")).toBe("负责 李四 已离开企业");
    const root = openPanel(chip);
    expect(checkedKind(root).textContent).toBe("同事");
    await within(root).findByRole("option", { name: /张三/ });
    expect(within(root).getByText("已离开企业")).toBeTruthy();
    expect(within(root).queryByRole("option", { name: /李四/ })).toBeNull();
    expect(confirmButton(root).disabled).toBe(true);
    fireEvent.click(within(root).getByRole("option", { name: /张三/ }));
    confirmPanel(root);
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        colleague: expect.objectContaining({ userUuid: "u-1", display: "张三" }),
      }),
    );
  });

  it("同事还在企业里：没有标注，打开预选他", async () => {
    const value = { ...START, colleague: { userUuid: "u-2", display: "李四" } };
    render(<AssigneePanel value={value} onConfirm={onConfirm} />);
    expect(screen.queryByTestId("assignee-colleague-left")).toBeNull();
    const root = openPanel();
    const option = await within(root).findByRole("option", { name: /李四/ });
    expect(option.getAttribute("aria-selected")).toBe("true");
    expect(confirmButton(root).disabled).toBe(false);
  });
});
