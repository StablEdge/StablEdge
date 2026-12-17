import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COLLEAGUE_ASSIGN_ENABLED } from "../assignee/constants";
import { COLLEAGUE_TASK_ACTIONS, TASK_LINKS_MAX, URL_LINK_VALUE_MAX_CHARS } from "./constants";
import {
  COLLEAGUE_TASK_STATUS,
  STARTABLE_STATUSES,
  TASK_REASON_MAX_CHARS,
  TASK_SUMMARY_MAX_CHARS,
} from "./taskActionConstants";
import { TERMINAL_STATUSES } from "./taskStatus";
import {
  HISTORY_COLLEAGUE_PREFIX,
  HISTORY_KIND_DISPATCHED,
  HISTORY_KIND_DISPATCH_FAILED,
} from "./historySentence";
import { SHARE_TASK_BIZ_CODE, SHARE_TASK_CODE_NAME } from "./taskCodes";
import { COLLEAGUE_HISTORY_SEPARATOR } from "./cancelReason";

const read = (relative: string) => readFileSync(resolve(process.cwd(), relative), "utf8");
const RUST_CONSTANTS = read("src-tauri/src/issues/colleague/constants.rs");
const RUST_SHARE_CODES = read("src-tauri/src/collab/share/codes.rs");
const RUST_ACTIONS = read("src-tauri/src/issues/colleague/actions.rs");
const RUST_HISTORY_KIND = read("src-tauri/src/issues/history_kind.rs");
const RUST_REMOTE = read("src-tauri/src/issues/colleague/remote.rs");

/** 取 Rust 字符串常量 `pub const NAME: &str = "value";` 的值。 */
function rustStr(source: string, name: string): string | undefined {
  return new RegExp(`pub const ${name}: &str = "([^"]*)";`).exec(source)?.[1];
}

/** 取 Rust `pub const NAME: T = value;` 的值（去掉数字分隔符）。 */
function rustConst(name: string): string {
  const match = new RegExp(`pub const ${name}: \\w+ = ([^;]+);`).exec(RUST_CONSTANTS);
  if (!match) throw new Error(`Rust 常量 ${name} 没找到`);
  return match[1].replace(/_/g, "").trim();
}

describe("同事接手常量与宿主对齐", () => {
  it("链接上限与 url 值上限一致", () => {
    expect(Number(rustConst("TASK_LINKS_MAX"))).toBe(TASK_LINKS_MAX);
    expect(Number(rustConst("URL_LINK_VALUE_MAX_CHARS"))).toBe(URL_LINK_VALUE_MAX_CHARS);
  });

  it("拒绝原因 / 交回说明上限与任务状态值一致", () => {
    expect(Number(rustConst("TASK_REASON_MAX_CHARS"))).toBe(TASK_REASON_MAX_CHARS);
    expect(Number(rustConst("TASK_SUMMARY_MAX_CHARS"))).toBe(TASK_SUMMARY_MAX_CHARS);
    for (const value of Object.values(COLLEAGUE_TASK_STATUS)) {
      expect(RUST_CONSTANTS).toContain(`: &str = "${value}";`);
    }
  });

  it("派发历史的种类与正文前缀与宿主一致（Q275）", () => {
    expect(rustStr(RUST_HISTORY_KIND, "DISPATCHED")).toBe(HISTORY_KIND_DISPATCHED);
    expect(rustStr(RUST_CONSTANTS, "HISTORY_KIND_DISPATCH_FAILED")).toBe(
      HISTORY_KIND_DISPATCH_FAILED,
    );
    expect(rustStr(RUST_CONSTANTS, "HISTORY_ACTOR_COLLEAGUE_PREFIX")).toBe(
      HISTORY_COLLEAGUE_PREFIX,
    );
  });

  it("状态历史正文的分隔与宿主 remote::history_text 一致", () => {
    // 宿主没有分隔符常量，拼法是 `.join("：")` 与 `format!("{}：{extra}", ...)` 字面量。
    expect(RUST_REMOTE).toContain(`.join("${COLLEAGUE_HISTORY_SEPARATOR}")`);
    expect(RUST_REMOTE).toContain(`format!("{}${COLLEAGUE_HISTORY_SEPARATOR}{extra}"`);
  });

  it("可开始做的状态与宿主 status::STARTABLE 一致", () => {
    const status = /pub mod status \{([\s\S]*?)\n\}/.exec(RUST_CONSTANTS)?.[1] ?? "";
    const value = (name: string) =>
      new RegExp(`pub const ${name}: &str = "([^"]+)";`).exec(status)?.[1];
    const list = /pub const STARTABLE: &\[&str\] = &\[([^\]]*)\];/.exec(status)?.[1] ?? "";
    const names = list
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    expect(names.length).toBeGreaterThan(0);
    expect(names.map(value)).toEqual([...STARTABLE_STATUSES]);
  });

  it("派任务终态与宿主 status::TERMINAL 一致，在途即非终态", () => {
    const status = /pub mod status \{([\s\S]*?)\n\}/.exec(RUST_CONSTANTS)?.[1] ?? "";
    const value = (name: string) =>
      new RegExp(`pub const ${name}: &str = "([^"]+)";`).exec(status)?.[1];
    const list = /pub const TERMINAL: &\[&str\] = &\[([^\]]*)\];/.exec(status)?.[1] ?? "";
    const names = list
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    expect(names.length).toBeGreaterThan(0);
    expect(names.map(value)).toEqual([...TERMINAL_STATUSES]);
    expect(read("src-tauri/src/issues/colleague/transitions.rs")).toMatch(
      /pub fn in_flight\(status: &str\) -> bool \{\s*!is_terminal\(status\)\s*\}/,
    );
  });

  it("前端「同事」分组开关与宿主总开关一致（默认开）", () => {
    expect(rustConst("COLLEAGUE_TASK_ENABLED")).toBe(String(COLLEAGUE_ASSIGN_ENABLED));
    expect(COLLEAGUE_ASSIGN_ENABLED).toBe(true);
  });

  it("派任务码与码名一致", () => {
    for (const key of Object.keys(SHARE_TASK_BIZ_CODE) as (keyof typeof SHARE_TASK_BIZ_CODE)[]) {
      expect(RUST_SHARE_CODES).toContain(
        `(${SHARE_TASK_BIZ_CODE[key]}, "${SHARE_TASK_CODE_NAME[key]}")`,
      );
    }
    expect(RUST_SHARE_CODES).toContain(`"${SHARE_TASK_CODE_NAME.TASK_UNSUPPORTED}"`);
  });

  it("动作名都在宿主 TaskAction 里", () => {
    const body = /pub enum TaskAction \{([\s\S]*?)\}/.exec(RUST_ACTIONS)?.[1] ?? "";
    const variants = body
      .split("\n")
      .map((line) => line.trim().replace(/,$/, ""))
      .filter((line) => /^[A-Z]\w*$/.test(line))
      .map((name) => name.replace(/[A-Z]/g, (c, i: number) => (i ? "_" : "") + c.toLowerCase()));
    expect(variants).toEqual([...COLLEAGUE_TASK_ACTIONS]);
  });
});
