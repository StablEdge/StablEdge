import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo } from "../../../generated/commands";
import { WORKSPACE_KIND_LOCAL } from "../../../components/Layout/workspaceSidebar/constants";
import { initI18n } from "../../../i18n";

import { CicdProjectPickerModal } from "./CicdProjectPickerModal";

const PROJECT = {
  uuid: "ws-1",
  name: "stabledge",
  path: "D:\\work",
  kind: WORKSPACE_KIND_LOCAL,
} as WorkspaceInfo;

beforeAll(async () => {
  await initI18n("zh-CN");
});

function renderPicker(patch: Partial<Parameters<typeof CicdProjectPickerModal>[0]> = {}) {
  const props = {
    workspaces: [PROJECT],
    workspace: null,
    repos: null,
    busy: false,
    error: null,
    onPickWorkspace: vi.fn(),
    onPickRepo: vi.fn(),
    onBack: vi.fn(),
    onCancel: vi.fn(),
    ...patch,
  };
  render(<CicdProjectPickerModal {...props} />);
  return props;
}

describe("CicdProjectPickerModal", () => {
  it("第一级列本地项目", () => {
    const props = renderPicker();
    fireEvent.click(screen.getByText("stabledge"));
    expect(props.onPickWorkspace).toHaveBeenCalledWith(PROJECT);
    expect(screen.queryByText("返回")).not.toBeInTheDocument();
  });

  it("第二级列项目根与项目内的独立子仓库", () => {
    const props = renderPicker({
      workspace: PROJECT,
      repos: ["D:\\work", "D:\\work\\wt-a", "D:\\work\\apps\\web"],
    });
    expect(screen.getByTestId("cicd-repo-picker").querySelectorAll("li")).toHaveLength(3);
    expect(screen.getByText("项目根目录")).toBeInTheDocument();
    fireEvent.click(screen.getByText("apps/web"));
    expect(props.onPickRepo).toHaveBeenCalledWith("D:\\work\\apps\\web");
    fireEvent.click(screen.getByText("返回"));
    expect(props.onBack).toHaveBeenCalled();
  });

  it("查找中与没有仓库时给出提示", () => {
    renderPicker({ workspace: PROJECT, repos: null });
    expect(screen.getByText("正在查找项目里的 Git 仓库…")).toBeInTheDocument();
  });

  it("项目里没有仓库", () => {
    renderPicker({ workspace: PROJECT, repos: [] });
    expect(screen.getByText(/没有找到 Git 仓库/)).toBeInTheDocument();
  });
});
