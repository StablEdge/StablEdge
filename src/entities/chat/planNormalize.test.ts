import { describe, expect, it } from "vitest";
import {
  normalizePlanTodo,
  normalizeStoredPlan,
  normalizeTodoItems,
  planTodosOf,
  renderablePlanTodos,
} from "./planNormalize";

describe("normalizeStoredPlan", () => {
  it("rejects non-objects and plans without plan_id", () => {
    expect(normalizeStoredPlan(null)).toBeNull();
    expect(normalizeStoredPlan("plan")).toBeNull();
    expect(normalizeStoredPlan([])).toBeNull();
    expect(normalizeStoredPlan({ title: "T", todos: [] })).toBeNull();
  });

  it("coerces todos, text fields and lists to safe shapes", () => {
    const plan = normalizeStoredPlan({
      plan_id: "p1",
      title: { text: "T" },
      todos: { 0: "not an array" },
      open_questions: ["q1", null, 2],
      extra: "kept",
    });
    expect(plan).not.toBeNull();
    expect(plan?.title).toBe('{"text":"T"}');
    expect(plan?.todos).toEqual([]);
    expect(plan?.open_questions).toEqual(["q1", "2"]);
    expect((plan as unknown as Record<string, unknown>).extra).toBe("kept");
  });

  it("drops todos without id and keeps valid ones", () => {
    const plan = normalizeStoredPlan({
      plan_id: "p1",
      title: "T",
      todos: [null, { content: "no id" }, { id: "t1", content: { a: 1 } }],
    });
    expect(plan?.todos).toEqual([{ id: "t1", content: '{"a":1}', status: "pending" }]);
  });
});

describe("normalizePlanTodo", () => {
  it("returns null for malformed todos", () => {
    expect(normalizePlanTodo(undefined)).toBeNull();
    expect(normalizePlanTodo({ content: "x" })).toBeNull();
  });

  it("partial deltas keep only the fields the frame carried", () => {
    expect(normalizePlanTodo({ id: "t1", status: "completed" }, true)).toEqual({
      id: "t1",
      status: "completed",
    });
  });
});

describe("normalizeTodoItems", () => {
  it("returns [] for non-arrays and fills missing ids", () => {
    expect(normalizeTodoItems(null)).toEqual([]);
    expect(normalizeTodoItems([1, { content: "a", status: "weird" }])).toEqual([
      { id: "todo-1", content: "a", activeForm: "", status: "pending" },
    ]);
  });
});

describe("render-side tolerance", () => {
  it("planTodosOf tolerates non-array todos and null entries", () => {
    expect(planTodosOf({ todos: "x" as never })).toEqual([]);
    expect(planTodosOf(null)).toEqual([]);
    const todos = [null, { id: "t", content: "c", status: "pending" }];
    expect(planTodosOf({ todos: todos as never })).toHaveLength(1);
  });

  it("renderablePlanTodos keeps valid entries by reference", () => {
    const ok = { id: "t1", content: "c", status: "pending" as const };
    const result = renderablePlanTodos([ok, { id: 2, content: null }]);
    expect(result[0]).toBe(ok);
    expect(result[1]).toMatchObject({ id: "2", content: "" });
  });
});
