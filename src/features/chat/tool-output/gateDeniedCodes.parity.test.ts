/**
 * gate 拒绝码跨端一致：前端 `GATE_DENIED_CODES` 必须覆盖 sidecar `app/issues_gate/constants.py` 里的
 * 每个 `ISSUE_*_DENIED`，以及宿主 `src-tauri/src/issues/codes.rs` 里每个 `ISSUE_*_DENIED` / `ISSUE_GATE_*`
 * （显式排除的除外）。任一端新增拒绝码而前端没登记时直接失败，免得工具卡把拦下的调用显示成「成功」。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GATE_DENIED_CODES } from "./constants";

const PY_ISSUES_GATE_CONSTANTS = "python/app/issues_gate/constants.py";
const RUST_ISSUE_CODES = "src-tauri/src/issues/codes.rs";

/** 宿主里不会出现在工具回执开头的拒绝码 → 理由。 */
const NON_TOOL_CODES: Readonly<Record<string, string>> = {
  ISSUE_SYNC_OUTBOUND_DENIED: "任务双向同步的出网拒绝，只出现在同步错误里，不是工具回执",
  ISSUE_AGENT_INBOX_DENIED:
    "/secure/issue/inbox 的读权限拒绝（外部任务会话不能读本人待办），issue 工具包成 " +
    "{ok:false,error:{code}} 结构化结果回给模型，不以「码:」开头，也不是执行 gate",
};

function read(path: string): string {
  return readFileSync(resolve(path), "utf8");
}

/** Python 里 `ISSUE_*_DENIED = "..."` 的名字 → 值。 */
function pythonDeniedCodes(): Map<string, string> {
  const pairs = [...read(PY_ISSUES_GATE_CONSTANTS).matchAll(/^(ISSUE_\w+_DENIED) = "([^"]+)"$/gm)];
  return new Map(pairs.map((m) => [m[1], m[2]]));
}

/** Rust 里 `pub const ISSUE_*_DENIED` / `ISSUE_GATE_*` 的名字 → 值。 */
function rustGateCodes(): Map<string, string> {
  const pairs = [
    ...read(RUST_ISSUE_CODES).matchAll(
      /^pub const (ISSUE_(?:GATE_\w+|\w+_DENIED)): &str = "([^"]+)";$/gm,
    ),
  ];
  return new Map(pairs.map((m) => [m[1], m[2]]));
}

describe("gate denied codes stay identical across sidecar / host / TS", () => {
  it("两端常量名与取值相同", () => {
    const python = pythonDeniedCodes();
    const rust = rustGateCodes();
    expect(python.size).toBeGreaterThan(0);
    expect(rust.size).toBeGreaterThan(0);
    for (const [name, value] of [...python, ...rust]) expect(value, name).toBe(name);
  });

  it("前端列表无重复，且等于 sidecar ∪（宿主 − 排除表）", () => {
    expect(new Set(GATE_DENIED_CODES).size).toBe(GATE_DENIED_CODES.length);
    const expected = new Set([
      ...pythonDeniedCodes().values(),
      ...[...rustGateCodes().values()].filter((code) => !(code in NON_TOOL_CODES)),
    ]);
    expect([...GATE_DENIED_CODES].sort()).toEqual([...expected].sort());
  });

  it("排除表里的码都在宿主登记过、写明理由，且不在前端列表里", () => {
    const rust = rustGateCodes();
    for (const [code, reason] of Object.entries(NON_TOOL_CODES)) {
      expect(rust.has(code), code).toBe(true);
      expect(reason.length, code).toBeGreaterThan(0);
      expect(GATE_DENIED_CODES, code).not.toContain(code);
    }
  });
});
