import { fireEvent, render, screen } from "@testing-library/react";
import type { TFunction } from "i18next";
import { describe, expect, it, vi } from "vitest";
import { CloudKnowledgeToolbar } from "./CloudKnowledgeToolbar";
import { CLOUD_VIEW } from "./cloudEntryMeta";

const t = ((key: string) => key) as unknown as TFunction<"kb">;
const CAPS = {
  can_view: true,
  can_upload: true,
  can_create_folder: true,
  can_update: true,
  can_delete: true,
  can_set_visibility: false,
  read_only: false,
};

function renderToolbar(pathNames: string[], onViewChange = vi.fn(), onNavigate = vi.fn()) {
  render(
    <CloudKnowledgeToolbar
      t={t}
      path={pathNames.map((name) => ({ uuid: name, name, capabilities: CAPS }))}
      onNavigate={onNavigate}
      view={CLOUD_VIEW.LIST}
      onViewChange={onViewChange}
      loading={false}
      uploading={false}
      uploadProgress={null}
      uploadCancellable={false}
      onCancelUpload={vi.fn()}
      onRefresh={vi.fn()}
      onCreateFolder={vi.fn()}
      onUpload={vi.fn()}
    />,
  );
  return { onViewChange, onNavigate };
}

describe("CloudKnowledgeToolbar", () => {
  it("视图切换默认选中列表，点网格回调 grid", () => {
    const { onViewChange } = renderToolbar(["企业知识库"]);
    expect(screen.getByRole("radio", { name: "cloud.view.list" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("radio", { name: "cloud.view.grid" }));
    expect(onViewChange).toHaveBeenCalledWith(CLOUD_VIEW.GRID);
  });

  it("超过三级的面包屑保留首级和末两级，末级不是按钮", () => {
    const { onNavigate } = renderToolbar(["企业", "研发部", "2026", "Q4 规划"]);
    expect(screen.queryByRole("button", { name: "研发部" })).not.toBeInTheDocument();
    expect(
      screen.getByLabelText("企业 › 研发部 › 2026 › Q4 规划", { selector: "span" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Q4 规划" })).not.toBeInTheDocument();
    expect(screen.getByText("Q4 规划")).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("button", { name: "2026" }));
    expect(onNavigate).toHaveBeenCalledWith(2);
  });
});
