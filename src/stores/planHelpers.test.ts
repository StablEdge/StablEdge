import { describe, it, expect } from "vitest";
import {
  generateTitle,
  parseToolInput,
  isStoredPlan,
  planToHistoryText,
  getSegmentPlan,
  effectivePlanStatus,
  isPlanExecutable,
  isPlanExecuting,
} from "./planHelpers";
import type { ChatSegment, StoredPlan } from "../entities/chat/types";

describe("generateTitle", () => {
  it("returns trimmed content when short", () => {
    expect(generateTitle("  hello world  ")).toBe("hello world");
  });

  it("truncates at 30 chars with ellipsis", () => {
    const long = "a".repeat(50);
    const result = generateTitle(long);
    expect(result).toBe("a".repeat(30) + "...");
  });

  it("collapses newlines to spaces", () => {
    expect(generateTitle("line1\nline2\nline3")).toBe("line1 line2 line3");
  });
});

describe("parseToolInput", () => {
  it("returns empty object for blank input", () => {
    expect(parseToolInput("")).toEqual({});
    expect(parseToolInput("   ")).toEqual({});
  });

  it("parses standard JSON", () => {
    expect(parseToolInput('{"a":1}')).toEqual({ a: 1 });
  });

  it("wraps primitive values", () => {
    expect(parseToolInput('"hello"')).toEqual({ input: "hello" });
  });

  it("handles single-quoted keys via fallback normalization", () => {
    expect(parseToolInput("{'key': 'value'}")).toEqual({ key: "value" });
  });

  it("wraps unparseable text as raw input", () => {
    expect(parseToolInput("not json at all")).toEqual({
      input: "not json at all",
    });
  });
});

describe("isStoredPlan", () => {
  it("returns true for valid plan", () => {
    expect(isStoredPlan({ plan_id: "p1", title: "T", summary: "", todos: [] })).toBe(true);
  });

  it("rejects null / non-object", () => {
    expect(isStoredPlan(null)).toBe(false);
    expect(isStoredPlan("string")).toBe(false);
  });

  it("rejects missing fields", () => {
    expect(isStoredPlan({ plan_id: "p1" })).toBe(false);
    expect(isStoredPlan({ title: "T" })).toBe(false);
  });
});

describe("planToHistoryText", () => {
  const basePlan: StoredPlan = {
    plan_id: "p1",
    title: "My Plan",
    summary: "A summary",
    todos: [{ id: "t1", content: "Do thing", status: "pending" }],
  };

  it("includes title, summary, and todos", () => {
    const text = planToHistoryText(basePlan);
    expect(text).toContain("# My Plan");
    expect(text).toContain("A summary");
    expect(text).toContain("- [pending] Do thing");
  });

  it("includes assumptions and open_questions when present", () => {
    const plan: StoredPlan = {
      ...basePlan,
      assumptions: ["A1"],
      open_questions: ["Q1"],
    };
    const text = planToHistoryText(plan);
    expect(text).toContain("## 假设");
    expect(text).toContain("- A1");
    expect(text).toContain("## 待确认");
    expect(text).toContain("- Q1");
  });
});

describe("getSegmentPlan", () => {
  it("extracts plan from metadata", () => {
    const plan: StoredPlan = {
      plan_id: "p1",
      title: "T",
      summary: "",
      todos: [],
    };
    const seg = { metadata: { plan } } as unknown as ChatSegment;
    expect(getSegmentPlan(seg)).toBe(plan);
  });

  it("returns undefined when no plan metadata", () => {
    const seg = { metadata: {} } as unknown as ChatSegment;
    expect(getSegmentPlan(seg)).toBeUndefined();
  });

  it("returns undefined when metadata is absent", () => {
    const seg = {} as unknown as ChatSegment;
    expect(getSegmentPlan(seg)).toBeUndefined();
  });
});

describe("isPlanExecuting", () => {
  const basePlan: StoredPlan = {
    plan_id: "p1",
    title: "T",
    summary: "",
    todos: [
      { id: "t1", content: "One", status: "in_progress" },
      { id: "t2", content: "Two", status: "pending" },
    ],
    status: "executing",
    harnessResume: {
      schemaVersion: 1,
      planId: "p1",
      revision: 1,
      lifecycle: "active",
      resumable: true,
      interrupted: false,
      currentTodoIndex: 0,
    },
  };

  it("returns true for executing plans with unfinished todos", () => {
    expect(isPlanExecuting(basePlan)).toBe(true);
  });

  it("returns false when all executing todos are completed", () => {
    expect(
      isPlanExecuting({
        ...basePlan,
        todos: basePlan.todos.map((todo) => ({ ...todo, status: "completed" })),
      }),
    ).toBe(false);
  });

  it("returns false for completed plans", () => {
    expect(isPlanExecuting({ ...basePlan, status: "completed" })).toBe(false);
  });

  it("keeps empty executing plans in running state until a terminal status arrives", () => {
    expect(isPlanExecuting({ ...basePlan, todos: [] })).toBe(true);
  });

  it("treats non-harness executing plans (legacy Plan-mode data) as handed off", () => {
    const legacy = { ...basePlan, harnessResume: undefined };
    expect(isPlanExecuting(legacy)).toBe(false);
    expect(effectivePlanStatus(legacy)).toBe("handed_off");
    expect(isPlanExecutable(legacy)).toBe(false);
  });

  it("only awaiting plans are executable", () => {
    expect(isPlanExecutable({ ...basePlan, status: undefined, harnessResume: undefined })).toBe(
      true,
    );
    expect(isPlanExecutable({ ...basePlan, status: "awaiting_confirmation" })).toBe(true);
    expect(isPlanExecutable({ ...basePlan, status: "superseded" })).toBe(false);
  });
});
