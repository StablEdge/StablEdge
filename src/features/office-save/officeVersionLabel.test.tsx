/**
 * 版本列表标签：写前基线 / 恢复前 / 人工保存给固定文案（45-1）。
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tEditor, initI18n } from "../../i18n";
import { OfficeVersionDialog } from "../office-version/OfficeVersionDialog";
import {
  OFFICE_MANUAL_SAVE_ACTION,
  OFFICE_PRE_RESTORE_ACTION,
  OFFICE_PRE_WRITE_ACTION,
} from "./constants";
import { officeVersionLabel } from "./officeVersionLabel";

const t = (key: string) => tEditor(key);

beforeEach(async () => {
  await initI18n("zh-CN");
});

describe("officeVersionLabel", () => {
  it("写前基线显示「Agent 修改前的原文件」", () => {
    const label = officeVersionLabel({ actionName: OFFICE_PRE_WRITE_ACTION, toolName: "x" }, t);
    expect(label).toBe("Agent 修改前的原文件");
  });

  it("恢复前与人工保存给固定文案，其余沿用动作名 / 工具名", () => {
    expect(officeVersionLabel({ actionName: OFFICE_PRE_RESTORE_ACTION, toolName: "" }, t)).toBe(
      "恢复前自动备份",
    );
    expect(officeVersionLabel({ actionName: OFFICE_MANUAL_SAVE_ACTION, toolName: "" }, t)).toBe(
      "手动保存",
    );
    expect(officeVersionLabel({ actionName: "更新封面", toolName: "office_pptx" }, t)).toBe(
      "更新封面",
    );
    expect(officeVersionLabel({ actionName: "", toolName: "office_pptx" }, t)).toBe("office_pptx");
  });

  it("英文下写前基线也有可读文案", async () => {
    await initI18n("en-US");
    const key = "office.version.action.preWrite";
    const label = officeVersionLabel({ actionName: OFFICE_PRE_WRITE_ACTION, toolName: "" }, t);
    expect(label).toBe(t(key));
    expect(label).not.toBe(key);
    expect(label).not.toMatch(/[\u3400-\u9fff]/);
  });

  it("文件面板的版本弹框同样显示基线标签", () => {
    render(
      <OfficeVersionDialog
        records={[
          {
            versionId: "v1",
            path: "/ws/deck.pptx",
            actionName: OFFICE_PRE_WRITE_ACTION,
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
        onRestore={vi.fn()}
      />,
    );
    expect(screen.getByText("Agent 修改前的原文件")).toBeInTheDocument();
  });
});
