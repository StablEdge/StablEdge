import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { TOOL_STATUS_SUCCESS } from "../constants";
import { TerminalToolCard } from "./TerminalToolCall";

const invokeCmd = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

const EXIT_CODE = 2;
const INPUT = JSON.stringify({ action: "execute", command: "Get-Item missing" });

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("TerminalToolCard 非零退出码", () => {
  it("退出码标签带悬停说明：命令失败不等于对话中断", () => {
    render(
      <TerminalToolCard
        icon={null}
        input={INPUT}
        output={`[stderr]\nnot found\n[exit_code: ${EXIT_CODE}]`}
        status={TOOL_STATUS_SUCCESS}
        toolCallId="call-exit"
      />,
    );
    const tag = screen.getByText(`退出码 ${EXIT_CODE}`).closest("[data-status-tone]");
    expect(tag).toHaveAttribute("title", `命令以退出码 ${EXIT_CODE} 结束，对话没有中断`);
  });
});
