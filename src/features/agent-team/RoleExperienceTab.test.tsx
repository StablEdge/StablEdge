import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

import type { RoleExperience } from "../../generated/commands";
import { RoleEditorDialog } from "./RoleEditor";
import { filterRoleExperience } from "./roleExperience";
import { seedLibrary, testRole } from "./teamTestHost";

const ROLE = testRole("coder", "程序员");

function entry(id: string, title: string, keywords: string[], extra: Partial<RoleExperience> = {}) {
  return {
    id,
    roleId: ROLE.id,
    title,
    body: `${title}的说明`,
    keywords,
    hits: 0,
    verified: 1,
    createdAt: 10,
    updatedAt: 10,
    lastUsedAt: null,
    ...extra,
  };
}

const ENTRIES: RoleExperience[] = [
  entry("e1", "改登录要跑 auth 测试", ["登录", "测试"], { verified: 3, hits: 7, lastUsedAt: 20 }),
  entry("e2", "导出保留列顺序", ["导出"]),
];

function host() {
  invokeCmd.mockImplementation((cmd: string) => {
    if (cmd === CMD.TEAM_ROLE_EXPERIENCE_LIST) {
      return Promise.resolve({ entries: ENTRIES, maxEntries: 50 });
    }
    if (cmd === CMD.TEAM_ROLE_EXPERIENCE_DELETE) return Promise.resolve(null);
    return Promise.reject(new Error(cmd));
  });
}

const openTab = async () => {
  const tab = () => screen.getByRole("tab", { name: /agentTeam.roleTab.experience/ });
  await waitFor(() => expect(tab()).toHaveTextContent("2"));
  fireEvent.click(tab());
};

describe("角色编辑器的经验页签", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    seedLibrary([ROLE], []);
  });

  it("列出标题、说明、关键词与使用情况", async () => {
    host();
    render(<RoleEditorDialog role={ROLE} isNew={false} onClose={() => {}} />);
    await openTab();
    const [first, second] = screen.getAllByRole("listitem");
    expect(within(first).getByText("改登录要跑 auth 测试")).toBeInTheDocument();
    expect(within(first).getByText("登录")).toBeInTheDocument();
    expect(within(first).getByText("agentTeam.experience.verified")).toBeInTheDocument();
    expect(within(first).getByText("agentTeam.experience.used")).toBeInTheDocument();
    expect(within(first).getByText("agentTeam.experience.lastUsed")).toBeInTheDocument();
    expect(within(second).getByText("agentTeam.experience.unused")).toBeInTheDocument();
    expect(within(second).queryByText("agentTeam.experience.lastUsed")).toBeNull();
  });

  it("按关键词搜索，删除要再确认", async () => {
    host();
    render(<RoleEditorDialog role={ROLE} isNew={false} onClose={() => {}} />);
    await openTab();
    fireEvent.change(screen.getByRole("textbox", { name: "agentTeam.experience.search" }), {
      target: { value: "导出" },
    });
    const [only] = screen.getAllByRole("listitem");
    fireEvent.click(within(only).getByRole("button", { name: "agentTeam.experience.delete" }));
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.TEAM_ROLE_EXPERIENCE_DELETE, expect.anything());
    fireEvent.click(within(only).getByRole("button", { name: "agentTeam.common.delete" }));
    await waitFor(() => expect(screen.queryAllByRole("listitem")).toHaveLength(0));
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.TEAM_ROLE_EXPERIENCE_DELETE,
      expect.objectContaining({ roleId: ROLE.id, experienceId: "e2" }),
    );
  });

  it("新角色的经验和资料页签都不可点", () => {
    render(<RoleEditorDialog role={ROLE} isNew onClose={() => {}} />);
    expect(screen.getByRole("tab", { name: /agentTeam.roleTab.experience/ })).toBeDisabled();
    expect(screen.getByRole("tab", { name: /agentTeam.roleTab.knowledge/ })).toBeDisabled();
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("每个词都要命中标题、说明或关键词", () => {
    expect(filterRoleExperience(ENTRIES, "auth 测试").map((e) => e.id)).toEqual(["e1"]);
    expect(filterRoleExperience(ENTRIES, "说明").map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(filterRoleExperience(ENTRIES, "登录 导出")).toEqual([]);
  });
});
