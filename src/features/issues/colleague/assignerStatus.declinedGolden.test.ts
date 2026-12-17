/**
 * 派出方「被拒绝、回到我手上」前后端同一口径（用户 11-16 定，0.4.5 补齐托盘与系统提醒）：前端
 * `isDeclinedBack`（列表「被拒绝」组）与宿主 `issues::service::declined_back`（收件箱计数）读同一份金样，
 * 宿主侧见 `src-tauri/src/issues/tests/inbox_declined_back_tests.rs`。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { IssueRecord } from "../../../generated/commands";
import { isDeclinedBack } from "./assignerStatus";

const GOLDEN = "src-tauri/tests/fixtures/issue_declined_back_cases.json";

interface GoldenCase {
  name: string;
  patch?: Record<string, unknown>;
  colleaguePatch?: Record<string, unknown>;
  expected: boolean;
}

const golden = JSON.parse(readFileSync(resolve(GOLDEN), "utf8")) as {
  base: Record<string, unknown> & { colleague: Record<string, unknown> };
  cases: GoldenCase[];
};

function recordOf(item: GoldenCase): IssueRecord {
  const colleague = { ...golden.base.colleague, ...item.colleaguePatch };
  return { ...golden.base, ...item.patch, colleague } as unknown as IssueRecord;
}

describe("被拒绝回到我手上：与宿主收件箱计数共用金样", () => {
  it("金样覆盖算与不算两边", () => {
    expect(golden.cases.length).toBeGreaterThanOrEqual(10);
    expect(golden.cases.some((item) => item.expected)).toBe(true);
    expect(golden.cases.some((item) => !item.expected)).toBe(true);
  });

  it.each(golden.cases.map((item) => [item.name, item] as const))("%s", (_name, item) => {
    expect(isDeclinedBack(recordOf(item))).toBe(item.expected);
  });
});
