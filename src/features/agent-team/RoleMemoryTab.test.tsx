import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

import type { RoleMemoryEntry } from "../../generated/commands";
import { RoleEditorDialog } from "./RoleEditor";
import { filterRoleMemory } from "./roleMemory";
import { seedLibrary, testRole } from "./teamTestHost";

const ROLE = testRole("writer", "文案");

function entry(id: string, text: string, tags: string[], createdAt: number, revision = 1) {
  return { id, roleId: ROLE.id, text, tags, revision, createdAt, updatedAt: createdAt };
}

const ENTRIES: RoleMemoryEntry[] = [
  entry("m1", "客户偏好蓝色主色", ["客户偏好"], 10, 3),
  entry("m2", "秋季主题用暖橙", ["秋季"], 20),
];

function hostWithMemory() {
  invokeCmd.mockImplementation((cmd: string) => {
    if (cmd === CMD.TEAM_ROLE_MEMORY_LIST) {
      return Promise.resolve({ entries: ENTRIES, maxEntries: 200 });
    }
    if (cmd === CMD.TEAM_ROLE_MEMORY_DELETE) return Promise.resolve(null);
    return Promise.reject(new Error(cmd));
  });
}

const openMemoryTab = async () => {
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: /agentTeam.roleTab.memory/ })).toHaveTextContent("2"),
  );
  fireEvent.click(screen.getByRole("tab", { name: /agentTeam.roleTab.memory/ }));
};

describe("角色编辑器的记忆页签", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    seedLibrary([ROLE], []);
  });

  it("页签带条数，新记下的在前，页脚按钮只在设定页", async () => {
    hostWithMemory();
    render(<RoleEditorDialog role={ROLE} isNew={false} onClose={() => {}} />);
    expect(screen.getByRole("button", { name: "agentTeam.common.save" })).toBeInTheDocument();
    await openMemoryTab();

    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => item.querySelector("p")?.textContent)).toEqual([
      "秋季主题用暖橙",
      "客户偏好蓝色主色",
    ]);
    expect(within(items[1]).getByText("agentTeam.memory.edited")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "agentTeam.common.save" })).toBeNull();
  });

  it("按正文或标签搜索", async () => {
    hostWithMemory();
    render(<RoleEditorDialog role={ROLE} isNew={false} onClose={() => {}} />);
    await openMemoryTab();
    fireEvent.change(screen.getByRole("textbox", { name: "agentTeam.memory.search" }), {
      target: { value: "秋季" },
    });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("删除要再确认一次，确认后从列表里去掉", async () => {
    hostWithMemory();
    render(<RoleEditorDialog role={ROLE} isNew={false} onClose={() => {}} />);
    await openMemoryTab();
    const first = screen.getAllByRole("listitem")[0];
    fireEvent.click(within(first).getByRole("button", { name: "agentTeam.memory.delete" }));
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.TEAM_ROLE_MEMORY_DELETE, expect.anything());
    fireEvent.click(within(first).getByRole("button", { name: "agentTeam.common.delete" }));

    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.TEAM_ROLE_MEMORY_DELETE,
      expect.objectContaining({ roleId: ROLE.id, memoryId: "m2" }),
    );
  });

  it("新角色的记忆页签不可点，也不去读", () => {
    render(<RoleEditorDialog role={ROLE} isNew onClose={() => {}} />);
    expect(screen.getByRole("tab", { name: /agentTeam.roleTab.memory/ })).toBeDisabled();
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("没有记忆时显示空状态", async () => {
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === CMD.TEAM_ROLE_MEMORY_LIST
        ? Promise.resolve({ entries: [], maxEntries: 200 })
        : Promise.reject(new Error(cmd)),
    );
    render(<RoleEditorDialog role={ROLE} isNew={false} onClose={() => {}} />);
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /agentTeam.roleTab.memory/ })).toHaveTextContent("0"),
    );
    fireEvent.click(screen.getByRole("tab", { name: /agentTeam.roleTab.memory/ }));
    expect(screen.getByText("agentTeam.memory.empty")).toBeInTheDocument();
  });

  it("每个词都要命中正文或标签", () => {
    expect(filterRoleMemory(ENTRIES, "客户 蓝色").map((e) => e.id)).toEqual(["m1"]);
    expect(filterRoleMemory(ENTRIES, "客户 秋季")).toEqual([]);
    expect(filterRoleMemory(ENTRIES, "  ")).toHaveLength(2);
  });
});
