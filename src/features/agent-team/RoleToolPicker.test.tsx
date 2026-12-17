import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ROLE_CAPABILITY } from "./constants";
import { groupRoleTools } from "./roleToolGroups";
import { RoleToolPicker } from "./RoleToolPicker";
import { seedLibrary } from "./teamTestHost";

describe("RoleToolPicker", () => {
  beforeEach(() => seedLibrary([], []));

  it("按分组排工具，没归组的落到其他组", () => {
    expect(groupRoleTools(["web_search", "terminal", "text_file", "brand_new"])).toEqual([
      { key: "files", tools: ["text_file", "terminal"] },
      { key: "web", tools: ["web_search"] },
      { key: "other", tools: ["brand_new"] },
    ]);
  });

  it("只读角色看得到可操作工具但不能选，读写合一的工具标只读", () => {
    const onChange = vi.fn();
    render(<RoleToolPicker capability={ROLE_CAPABILITY.READONLY} tools={[]} onChange={onChange} />);
    const terminal = screen.getByTitle("terminal");
    expect(terminal).toBeDisabled();
    fireEvent.click(terminal);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTitle("text_file").textContent).toContain("agentTeam.roles.toolReadonly");
    expect(screen.getByTitle("web_search").textContent).not.toContain("toolReadonly");
    fireEvent.click(screen.getByTitle("web_search"));
    expect(onChange).toHaveBeenLastCalledWith(["web_search"]);
    expect(screen.getByTitle("ask_lead")).toBeInTheDocument();
  });

  it("全选只勾当前档位允许的，再点一次取消", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <RoleToolPicker capability={ROLE_CAPABILITY.READONLY} tools={[]} onChange={onChange} />,
    );
    const [filesSelectAll] = screen.getAllByText("agentTeam.roles.selectAll");
    fireEvent.click(filesSelectAll);
    expect(onChange).toHaveBeenLastCalledWith(["text_file"]);

    rerender(
      <RoleToolPicker
        capability={ROLE_CAPABILITY.OPERABLE}
        tools={["text_file", "terminal"]}
        onChange={onChange}
      />,
    );
    expect(screen.getByTitle("terminal")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getAllByText("agentTeam.roles.clearAll")[0]);
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});
