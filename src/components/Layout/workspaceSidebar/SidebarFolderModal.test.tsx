import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SidebarFolderModal } from "./SidebarFolderModal";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "sidebar.folderModal.createTitle": "新建分组",
        "sidebar.folderModal.editTitle": "编辑分组",
        "sidebar.folderModal.name": "名称",
        "sidebar.folderModal.icon": "图标",
        "sidebar.folderModal.color": "颜色",
        "sidebar.folderModal.seedHint": "把「{{names}}」放进这个分组",
        "sidebar.folderModal.save": "保存",
        "sidebar.folderModal.cancel": "取消",
        "sidebar.folderNamePlaceholder": "分组名称",
      })[key] ?? key,
  }),
}));

const NEW_EDITOR = {
  folderId: null,
  seedThreadIds: ["t1", "t2"],
  seedLabels: ["排查登录", "修复构建"],
  name: "",
  icon: "folder" as const,
  color: "neutral" as const,
};

describe("SidebarFolderModal", () => {
  it("新建：显示拖拽种子、可选图标与颜色，保存回传", () => {
    const onSave = vi.fn();
    render(<SidebarFolderModal editor={NEW_EDITOR} onSave={onSave} onClose={vi.fn()} />);

    expect(screen.getByText("新建分组")).toBeTruthy();
    expect(screen.getByText(/放进这个分组/)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("分组名称"), { target: { value: "我的组" } });
    fireEvent.click(screen.getByRole("button", { name: "bug" }));
    fireEvent.click(screen.getByRole("button", { name: "danger" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledWith("我的组", "bug", "danger");
  });

  it("编辑：带出原名称 / 图标 / 颜色，空名不能保存", () => {
    const onSave = vi.fn();
    render(
      <SidebarFolderModal
        editor={{ ...NEW_EDITOR, folderId: "f1", name: "运维", icon: "bug", color: "danger" }}
        onSave={onSave}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText("编辑分组")).toBeTruthy();
    expect(screen.getByDisplayValue("运维")).toBeTruthy();

    fireEvent.change(screen.getByDisplayValue("运维"), { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });
});
