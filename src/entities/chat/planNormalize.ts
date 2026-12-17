/**
 * 方案 / 待办事件的入口校验（前端空值审查 B1）：sidecar 版本不一致或事件结构变了时，
 * `plan` 可能是 null、`todos` 不是数组、`content` 是对象。原来直接 `as StoredPlan` 落库，
 * 方案卡 `plan.todos.filter` 抛错，坏数据落盘后每次打开对话都复现。
 *
 * 这里只做「形状」兜底：缺了标识的整条丢弃（调用方记日志），其余字段按类型改成安全值，
 * 不认识的字段原样保留，不改语义。
 */
import { asId, asText, asTextList, isRecord } from "../../shared/text/payloadText";
import type { PlanTodo, StoredPlan, TodoItem } from "./planTypes";

const DEFAULT_PLAN_TODO_STATUS: PlanTodo["status"] = "pending";
const DEFAULT_TODO_ITEM_STATUS: TodoItem["status"] = "pending";
const TODO_ITEM_FALLBACK_ID_PREFIX = "todo-";

function optionalTextList(value: unknown): string[] | undefined {
  return value === undefined ? undefined : asTextList(value);
}

/**
 * 单条方案待办；没有 id 的返回 null。`partial`（`todo_delta` 增量）只修正帧里带了的字段，
 * 不补缺省值，以免合并时把已有的 content / status 冲掉。
 */
export function normalizePlanTodo(value: unknown, partial = false): PlanTodo | null {
  if (!isRecord(value)) return null;
  const id = asId(value.id);
  if (!id) return null;
  const todo = { ...value } as unknown as PlanTodo;
  todo.id = id;
  if (!partial || value.content !== undefined) todo.content = asText(value.content);
  if (typeof value.status === "string" && value.status) {
    todo.status = value.status as PlanTodo["status"];
  } else if (partial) {
    delete (todo as Partial<PlanTodo>).status;
  } else {
    todo.status = DEFAULT_PLAN_TODO_STATUS;
  }
  const acceptance = optionalTextList(value.acceptance_criteria);
  if (acceptance) todo.acceptance_criteria = acceptance;
  const artifacts = optionalTextList(value.expected_artifacts);
  if (artifacts) todo.expected_artifacts = artifacts;
  const verification = optionalTextList(value.verification);
  if (verification) todo.verification = verification;
  return todo;
}

/** 整份方案；不是对象或缺 `plan_id` 的返回 null。 */
export function normalizeStoredPlan(value: unknown): StoredPlan | null {
  if (!isRecord(value)) return null;
  const planId = asId(value.plan_id);
  if (!planId) return null;
  const plan = { ...value } as unknown as StoredPlan;
  plan.plan_id = planId;
  plan.title = asText(value.title);
  if (value.summary !== undefined) plan.summary = asText(value.summary);
  plan.todos = Array.isArray(value.todos)
    ? value.todos
        .map((todo) => normalizePlanTodo(todo))
        .filter((todo): todo is PlanTodo => todo !== null)
    : [];
  const assumptions = optionalTextList(value.assumptions);
  if (assumptions) plan.assumptions = assumptions;
  const openQuestions = optionalTextList(value.open_questions);
  if (openQuestions) plan.open_questions = openQuestions;
  return plan;
}

/**
 * 执行器 / worker 的细粒度清单：不是数组返回 []，丢掉不是对象的项；
 * 缺 id 的按位置补一个（清单只用来显示，不按 id 对账）。
 */
export function normalizeTodoItems(value: unknown): TodoItem[] {
  if (!Array.isArray(value)) return [];
  const items: TodoItem[] = [];
  for (const [index, raw] of value.entries()) {
    if (!isRecord(raw)) continue;
    const id = asId(raw.id) || `${TODO_ITEM_FALLBACK_ID_PREFIX}${index}`;
    const status =
      raw.status === "in_progress" || raw.status === "completed"
        ? raw.status
        : DEFAULT_TODO_ITEM_STATUS;
    items.push({
      ...(raw as unknown as TodoItem),
      id,
      content: asText(raw.content),
      activeForm: asText(raw.activeForm),
      status,
    });
  }
  return items;
}

/** 已落盘的方案可能是旧数据：`todos` 不是数组时按空清单处理，并丢掉不是对象的项。 */
export function planTodosOf(plan: Pick<StoredPlan, "todos"> | null | undefined): PlanTodo[] {
  if (!Array.isArray(plan?.todos)) return [];
  return plan.todos.filter((todo: unknown) => isRecord(todo));
}

/**
 * 方案卡渲染用的待办（B1）：丢掉不是对象的项，`id` / `content` 不是字符串的就地转成文本；
 * 本来就合规的项原样返回（引用不变），不影响卡片里按引用比较的逻辑。
 */
export function renderablePlanTodos(value: unknown): PlanTodo[] {
  if (!Array.isArray(value)) return [];
  const todos: PlanTodo[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const todo = raw as unknown as PlanTodo;
    if (typeof raw.id === "string" && typeof raw.content === "string") {
      todos.push(todo);
      continue;
    }
    todos.push({ ...todo, id: asId(raw.id), content: asText(raw.content) });
  }
  return todos;
}
