/**
 * 模板 + 参数 → `TaskDefinition`（纯函数，不落盘）。
 *
 * 占位符替换后交给现有 `task_save`：Rust 侧照常跑结构校验与无人值守校验，模板不开
 * 任何旁路。通知目标选远端渠道时，把模板里的 notify 节点换成同 id 的 remote 节点。
 */
import { TASK_SCHEMA_VERSION } from "../constants";
import type { TaskDefinition, TaskGraph, TaskNode, TaskSchedule } from "../types";
import { makeTaskId } from "../utils";
import { PARAM_PLACEHOLDER_RE, PLACEHOLDER_FORM, REMOTE_TEXT_SEPARATOR } from "./constants";
import { paramText, validateParams } from "./params";
import { buildMonthlyExpr } from "./scheduleRule";
import { isRemoteTarget } from "./types";
import type { TaskTemplate, TemplateParamValues } from "./types";

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 参数非法：`errors` 为 参数 id → 文案键。 */
export class TemplateParamsError extends Error {
  constructor(readonly errors: Record<string, string>) {
    super(Object.values(errors)[0] ?? "");
    this.name = "TemplateParamsError";
  }
}

export interface InstantiateOptions {
  t: Translate;
  /** 更新已有任务时传入，沿用原 id / 创建时间（同样走 task_save）。 */
  taskId?: string;
  createdAt?: string;
  timezone?: string;
  now?: Date;
}

function replacePlaceholders(text: string, template: TaskTemplate, values: TemplateParamValues) {
  return text.replace(PARAM_PLACEHOLDER_RE, (_match, form: string | undefined, id: string) => {
    const param = template.params.find((candidate) => candidate.id === id);
    if (!param || param.type === "notifyTarget") {
      throw new Error(`template ${template.id}: unknown placeholder ${id}`);
    }
    const value = paramText(values, id);
    if (form === PLACEHOLDER_FORM.JSON) return JSON.stringify(value);
    if (form === PLACEHOLDER_FORM.TEXT) {
      return param.options?.find((option) => option.value === value)?.display ?? value;
    }
    return value;
  });
}

function substitute(raw: unknown, template: TaskTemplate, values: TemplateParamValues): unknown {
  if (typeof raw === "string") return replacePlaceholders(raw, template, values);
  if (Array.isArray(raw)) return raw.map((item) => substitute(item, template, values));
  if (typeof raw === "object" && raw !== null) {
    return Object.fromEntries(
      Object.entries(raw).map(([key, value]) => [key, substitute(value, template, values)]),
    );
  }
  return raw;
}

function applyNotifyTargets(
  graph: TaskGraph,
  template: TaskTemplate,
  values: TemplateParamValues,
): TaskGraph {
  let nodes = graph.nodes;
  for (const param of template.params) {
    const target = values[param.id];
    if (param.type !== "notifyTarget" || !isRemoteTarget(target)) continue;
    nodes = nodes.map((node): TaskNode => {
      if (node.id !== param.nodeId || node.type !== "notify") return node;
      const text = [node.config.title, node.config.body ?? ""]
        .map((part) => part.trim())
        .filter(Boolean)
        .join(REMOTE_TEXT_SEPARATOR);
      return {
        type: "remote",
        id: node.id,
        config: {
          provider: target.provider,
          accountId: target.accountId,
          peerId: target.peerId,
          body: text,
        },
      };
    });
  }
  return { ...graph, nodes };
}

export function buildTemplateSchedule(
  template: TaskTemplate,
  values: TemplateParamValues,
  timezone: string,
): TaskSchedule {
  const spec = template.schedule;
  if (spec.kind === "interval") {
    return { kind: "interval", expr: paramText(values, spec.minutesParam), timezone };
  }
  if (spec.kind === "daily") {
    return { kind: "daily", expr: paramText(values, spec.timeParam), timezone };
  }
  const [hour, minute] = paramText(values, spec.timeParam).split(":").map(Number);
  const expr = buildMonthlyExpr({
    day: Number(paramText(values, spec.dayParam)),
    leadDays: Number(paramText(values, spec.leadDaysParam)),
    hour,
    minute,
  });
  // wire kind 仍是 daily：旧版遇到前缀只让这一条不触发，不会整份索引解析失败。
  return { kind: "daily", expr, timezone };
}

/** 校验并实例化；参数非法抛 [`TemplateParamsError`]。 */
export function instantiateTemplate(
  template: TaskTemplate,
  values: TemplateParamValues,
  options: InstantiateOptions,
): TaskDefinition {
  const errors = validateParams(template, values);
  if (Object.keys(errors).length > 0) throw new TemplateParamsError(errors);
  const graph = applyNotifyTargets(
    substitute(template.graph, template, values) as TaskGraph,
    template,
    values,
  );
  const now = (options.now ?? new Date()).toISOString();
  const timezone = options.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const title = values.title === undefined ? "" : paramText(values, "title");
  return {
    schemaVersion: TASK_SCHEMA_VERSION,
    id: options.taskId ?? makeTaskId(),
    name: title || options.t(template.nameKey),
    description: options.t("template.createdFrom", {
      name: options.t(template.nameKey),
      version: template.version,
    }),
    enabled: true,
    schedule: buildTemplateSchedule(template, values, timezone),
    workspace: null,
    graph,
    createdAt: options.createdAt ?? now,
    updatedAt: now,
  };
}
