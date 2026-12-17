import { describe, expect, it } from "vitest";
import { I18N_CLI_CANCELLED_HINT, OUTPUT_TOOL_CLI_INSTALL } from "./constants";
import { toolCancelledHint, toolCancelledHintKey } from "./cancelledHints";

const translate = (key: string) => `<${key}>`;

describe("toolCancelledHintKey", () => {
  it("cli_install 被用户取消且没有结果时给出取消提示", () => {
    const call = { toolName: OUTPUT_TOOL_CLI_INSTALL, cancelled: true };
    expect(toolCancelledHintKey(call)).toBe(I18N_CLI_CANCELLED_HINT);
    expect(toolCancelledHint(call, translate)).toBe(`<${I18N_CLI_CANCELLED_HINT}>`);
  });

  it("没登记的工具被取消时不显示", () => {
    const call = { toolName: "terminal", cancelled: true };
    expect(toolCancelledHintKey(call)).toBeNull();
    expect(toolCancelledHint(call, translate)).toBeUndefined();
  });

  it("cli_install 正常完成（有结果或没被取消）时不显示", () => {
    expect(
      toolCancelledHintKey({ toolName: OUTPUT_TOOL_CLI_INSTALL, cancelled: true, output: "{}" }),
    ).toBeNull();
    expect(toolCancelledHintKey({ toolName: OUTPUT_TOOL_CLI_INSTALL, output: "{}" })).toBeNull();
    expect(toolCancelledHintKey({ toolName: OUTPUT_TOOL_CLI_INSTALL })).toBeNull();
  });
});
