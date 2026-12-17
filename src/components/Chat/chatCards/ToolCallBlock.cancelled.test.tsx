import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { tChat } from "../../../i18n/t";
import { I18N_CLI_CANCELLED_HINT } from "../../../features/chat/tool-output/constants";

// FileToolCallCard 间接依赖 monaco-editor，在 jsdom 下无法解析；这里用轻量桩。
vi.mock("./FileToolCallCard", () => ({
  FileToolCallCard: () => <div data-testid="file-tool-call-card" />,
}));

import { ToolCallBlock } from "./ToolCallBlock";

const INPUT = '{"action":"commit","preview_token":"t"}';

function renderCall(toolName: string, extra: { output?: string; cancelled?: boolean }) {
  return render(<ToolCallBlock calls={[{ toolCallId: "c1", toolName, input: INPUT, ...extra }]} />);
}

describe("ToolCallBlock：用户中止后的取消提示", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("cli_install 被取消：展开后显示取消提示", async () => {
    const user = userEvent.setup();
    renderCall("cli_install", { cancelled: true });
    await user.click(screen.getByRole("button"));
    expect(screen.getByText(tChat(I18N_CLI_CANCELLED_HINT))).toBeInTheDocument();
  });

  it("没登记的工具被取消：不显示提示，保持不可展开", () => {
    const { container } = renderCall("unknown_tool", { cancelled: true });
    expect(screen.getByRole("button")).toBeDisabled();
    expect(container.textContent).not.toContain(tChat(I18N_CLI_CANCELLED_HINT));
  });

  it("cli_install 正常完成：不显示取消提示", () => {
    const { container } = renderCall("cli_install", { output: '{"installed": true}' });
    expect(container.textContent).not.toContain(tChat(I18N_CLI_CANCELLED_HINT));
  });
});
