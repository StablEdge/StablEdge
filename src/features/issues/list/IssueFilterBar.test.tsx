import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { intakeItem, intakeListing } from "../intake/intakeTestFixtures";
import { IssuesPage } from "../IssuesPage";
import { issueRecord } from "../issueTestFixtures";
import { useIssuesStore } from "../issuesStore";
import { useIssuesLayoutStore } from "../board/layoutStore";

const PDF = issueRecord({ id: "g", title: "导出 PDF 中文乱码", source: "github" });
const ROOM = issueRecord({ id: "m", title: "订会议室", source: "manual" });
const INCOMING = intakeItem({ id: "in-1", title: "登录页白屏" });

function rendered(): string {
  return screen.getByTestId("issue-list").textContent ?? "";
}

describe("IssueFilterBar（待办页）", () => {
  beforeEach(() => {
    useIssuesLayoutStore.setState({ layout: "list" });
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string, args?: { id?: string }) => {
      if (cmd === CMD.ISSUE_LIST) return [PDF, ROOM];
      if (cmd === CMD.ISSUE_INBOX) return { items: [], count: 0 };
      if (cmd === CMD.ISSUE_INTAKE_LIST) return intakeListing([INCOMING]);
      if (cmd === CMD.ISSUE_SYNC_CONFLICTS) return [];
      if (cmd === CMD.ISSUE_GET) {
        const issue = args?.id === "m" ? ROOM : PDF;
        return { issue, links: [], history: [], mandate: null };
      }
      return null;
    });
    useIssuesStore.setState(
      { ...useIssuesStore.getInitialState(), issues: [PDF, ROOM], loaded: true },
      true,
    );
  });

  it("关键词过滤列表，清空后恢复", async () => {
    render(<IssuesPage />);
    await waitFor(() => expect(rendered()).toContain("登录页白屏"));
    fireEvent.click(screen.getByRole("button", { name: /issues\.list\.filter\.search|搜索任务/ }));
    const search = screen.getByRole("textbox", { name: /issues\.list\.filter\.search|搜索任务/ });
    fireEvent.change(search, { target: { value: "pdf" } });
    expect(rendered()).toContain("导出 PDF 中文乱码");
    expect(rendered()).not.toContain("订会议室");
    expect(rendered()).not.toContain("登录页白屏");
    expect(screen.getByTestId("issue-filter-matched").textContent).toMatch(/1|matched/);
    fireEvent.click(screen.getByRole("button", { name: /issues\.list\.filter\.clear|清空筛选/ }));
    expect(rendered()).toContain("订会议室");
    expect(screen.queryByTestId("issue-filter-matched")).toBeNull();
  });

  it("按来源筛选：选「本人」只剩手动任务", async () => {
    render(<IssuesPage />);
    fireEvent.click(screen.getByTestId("issue-filter-button"));
    const group = await screen.findByRole("group", { name: /issues\.list\.filter\.source|来源/ });
    const self = Array.from(group.querySelectorAll("button")).find((button) =>
      /issues\.list\.source\.self|本人/.test(button.textContent ?? ""),
    );
    fireEvent.click(self as HTMLElement);
    expect(rendered()).toContain("订会议室");
    expect(rendered()).not.toContain("导出 PDF 中文乱码");
  });

  it("任务与待接入点开都是同一种详情弹窗，关闭后消失", async () => {
    render(<IssuesPage />);
    fireEvent.click(screen.getByText("订会议室"));
    await screen.findByRole("dialog");
    expect(document.querySelector("[data-detail-kind='issue']")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /issues\.detail\.close|关闭/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(await screen.findByText("登录页白屏"));
    await screen.findByRole("dialog");
    expect(document.querySelector("[data-detail-kind='intake']")).not.toBeNull();
    expect(screen.getByTestId("intake-detail")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
