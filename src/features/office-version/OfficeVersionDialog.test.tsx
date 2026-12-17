import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { OfficeVersionDialog } from "./OfficeVersionDialog";

beforeEach(async () => {
  await initI18n("zh-CN");
});

describe("OfficeVersionDialog", () => {
  it("renders versions and restores selected version", () => {
    const onRestore = vi.fn();

    render(
      <OfficeVersionDialog
        records={[
          {
            versionId: "v1",
            path: "/ws/deck.pptx",
            actionName: "更新封面",
            toolName: "office_pptx",
            byteSize: 12,
            createdAtMs: 1_700_000_000_000,
          },
        ]}
        error=""
        title="Office 版本"
        emptyLabel="暂无版本记录"
        cancelLabel="取消"
        restoreLabel="恢复"
        onClose={vi.fn()}
        onRestore={onRestore}
      />,
    );

    expect(screen.getByText("更新封面")).toBeInTheDocument();
    fireEvent.click(screen.getByText("恢复"));

    expect(onRestore).toHaveBeenCalledWith("v1");
  });
});
