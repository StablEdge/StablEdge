import { describe, expect, it } from "vitest";
import { displayToolOutput, isFailedToolOutput } from "./toolOutputDisplay";

const t = (key: string) => `<${key}>`;

const ERROR_LINE =
  "Error: LOCAL_CLI_INSTALL_FAILED: installer timed out after 600s and was stopped";
const PARTIAL_OUTPUT = `${ERROR_LINE}\npartial_install_hint: true. The install was interrupted and may have left partial files; installing again overwrites them.`;

describe("cli_install 结果卡", () => {
  it("带可能没装完标记时：保留报错，把标记行换成取消安装提示", () => {
    expect(isFailedToolOutput(PARTIAL_OUTPUT)).toBe(true);
    expect(displayToolOutput("cli_install", "{}", PARTIAL_OUTPUT, t)).toBe(
      `${ERROR_LINE}\n<abilityInstall.cancelledHint.cli>`,
    );
  });

  it("普通失败不加提示，照通用规则显示", () => {
    expect(displayToolOutput("cli_install", "{}", ERROR_LINE, t)).toBe(ERROR_LINE);
  });

  it("成功的 JSON 结果不显示正文", () => {
    const ok = JSON.stringify({ installed: true, path: "C:\\npm\\tsc.cmd" });
    expect(displayToolOutput("cli_install", "{}", ok, t)).toBe("");
  });

  it("别的工具里出现同样的字样不受影响", () => {
    expect(displayToolOutput("terminal", "{}", PARTIAL_OUTPUT, t)).toBe(PARTIAL_OUTPUT);
  });
});
