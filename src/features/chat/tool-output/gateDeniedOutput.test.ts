import { describe, expect, it } from "vitest";
import { GATE_DENIED_CODES } from "./constants";
import { displayToolOutput, isFailedToolOutput } from "./toolOutputDisplay";

const t = (key: string) => key;

/** 真实拦截样本：sidecar 问不到宿主时 `exec_cap.unreachable_message` 的回执。 */
const EXEC_CAP_SAMPLE =
  "ISSUE_EXEC_CAP_DENIED: 宿主不可达，无法确认会话是不是外部任务会话，未执行（oneshot）";

describe("gate 拒绝码开头的工具结果判为失败", () => {
  it.each(GATE_DENIED_CODES)("%s: 开头判失败", (code) => {
    expect(isFailedToolOutput(`${code}: 受任务约束的会话不能执行（oneshot）`)).toBe(true);
  });

  it.each(GATE_DENIED_CODES)("%s: 前有空白也判失败", (code) => {
    expect(isFailedToolOutput(`\n  ${code}: 详情`)).toBe(true);
  });

  it("真实样本判失败，正文照常显示", () => {
    expect(isFailedToolOutput(EXEC_CAP_SAMPLE)).toBe(true);
    expect(displayToolOutput("terminal", "{}", EXEC_CAP_SAMPLE, t)).toBe(EXEC_CAP_SAMPLE);
  });
});

describe("同样字样不在开头、或不是「码 + 冒号」时不判失败", () => {
  it.each(GATE_DENIED_CODES)("%s 出现在正文中间", (code) => {
    expect(isFailedToolOutput(`grep 命中：src/codes.rs:12 ${code}: 说明`)).toBe(false);
    expect(isFailedToolOutput(`[exit_code: 0]\n${code}: 只是日志里的一行`)).toBe(false);
  });

  it.each(GATE_DENIED_CODES)("%s 开头但不跟冒号", (code) => {
    expect(isFailedToolOutput(code)).toBe(false);
    expect(isFailedToolOutput(`${code}_SUFFIX: 别的码`)).toBe(false);
    expect(isFailedToolOutput(`${code} 已登记在 codes.rs`)).toBe(false);
  });
});
