// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { SidebarDeleteConfirm } from "./SidebarDeleteConfirm";

const invokeCmd = vi.fn();

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count === undefined ? key : `${key}:${opts.count}`,
  }),
}));

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

function renderThread() {
  render(
    <SidebarDeleteConfirm
      pending={{ kind: "thread", id: "t-1", title: "T" }}
      onConfirm={() => {}}
      onCancel={() => {}}
    />,
  );
}

describe("SidebarDeleteConfirm（Q-286-6 子代理对话计数）", () => {
  beforeEach(() => invokeCmd.mockReset());

  it("有子代理对话时写明会一并删除几个", async () => {
    invokeCmd.mockResolvedValue(3);
    renderThread();

    expect(await screen.findByText("thread.deleteConfirmWithSubagents:3")).toBeInTheDocument();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_SUBAGENT_CHILD_COUNT, { id: "t-1" });
  });

  it("没有子代理对话或查询失败时用原文案", async () => {
    invokeCmd.mockResolvedValueOnce(0);
    renderThread();
    expect(await screen.findByText("thread.deleteConfirm")).toBeInTheDocument();

    invokeCmd.mockRejectedValueOnce(new Error("db"));
    renderThread();
    expect(await screen.findAllByText("thread.deleteConfirm")).toHaveLength(2);
  });
});
