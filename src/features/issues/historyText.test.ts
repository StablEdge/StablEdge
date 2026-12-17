import { describe, expect, it } from "vitest";
import { hasOutcomeHead, historyTextParts, isOutcome } from "./historyText";

const label = (outcome: string) => `L:${outcome}`;

describe("historyTextParts", () => {
  it("结束事件：合法 outcome 换成结果名", () => {
    expect(historyTextParts({ kind: "ended", text: "completed" }, label)).toEqual(["L:completed"]);
  });

  it("结束事件带备注：结果名后追加备注", () => {
    expect(historyTextParts({ kind: "ended", text: "dropped\n 不需要了 " }, label)).toEqual([
      "L:dropped",
      "不需要了",
    ]);
  });

  it("结束事件正文不是合法 outcome 时原样显示", () => {
    expect(historyTextParts({ kind: "ended", text: "weird" }, label)).toEqual(["weird"]);
  });

  it("其他种类与空正文不换算", () => {
    expect(historyTextParts({ kind: "resumed", text: "completed" }, label)).toEqual(["completed"]);
    expect(historyTextParts({ kind: "ended", text: "" }, label)).toEqual([]);
  });

  it("hasOutcomeHead：结束类且开头是合法 outcome 时第一段才是结果名", () => {
    expect(hasOutcomeHead({ kind: "ended", text: "completed" })).toBe(true);
    expect(hasOutcomeHead({ kind: "ended", text: "dropped\n不需要了" })).toBe(true);
    expect(hasOutcomeHead({ kind: "ended", text: "weird" })).toBe(false);
    expect(hasOutcomeHead({ kind: "ended", text: "" })).toBe(false);
    expect(hasOutcomeHead({ kind: "resumed", text: "completed" })).toBe(false);
  });

  it("isOutcome 只认生成类型里的取值", () => {
    expect(isOutcome("cancelled")).toBe(true);
    expect(isOutcome("toString")).toBe(false);
  });
});
