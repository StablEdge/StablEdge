import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.hoisted(() => vi.fn());
const invokeCmdMock = vi.hoisted(() => vi.fn());
const notifyMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCommand: invokeCommandMock,
  invokeCmd: invokeCmdMock,
}));
vi.mock("../../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/notification")>()),
  sendDesktopNotification: notifyMock,
}));

import { auditGraphVarRefs } from "../../flow/engine/varRefAudit";
import { CMD } from "../../../platform/commands";
import { flowToTaskGraph, taskGraphToFlow } from "../graphAdapter";
import { runTaskNow } from "../runTask";
import { useTaskStore } from "../taskStore";
import type { TaskDefinition, TaskGraph } from "../types";
import { BUILTIN_TEMPLATES, findTemplate, graphPermissions } from "./catalog";
import { runSnippetLikeHost } from "./codeRunTestHost";
import { TOKEN_CONSUMING_NODE_TYPES } from "./constants";
import { instantiateTemplate, TemplateParamsError } from "./instantiate";
import { defaultParamValues, PARAM_ERROR } from "./params";
import { saveTemplateTask } from "./saveTemplateTask";
import { parseTaskTemplate, type TaskTemplate, type TemplateParamValues } from "./types";

const t = (key: string) => key;
const NOW = new Date("2026-11-03T00:00:00Z");

const SAMPLE_VALUES: Record<string, TemplateParamValues> = {
  "daily-reminder": { title: "喝水", body: "起来走走", time: "09:30" },
  "monthly-bill-reminder": { title: "交房租", body: "", day: "31", leadDays: "3", time: "09:00" },
  "price-monitor": {
    url: "https://api.example.com/quote",
    valuePath: "data.items[0].price",
    operator: "gt",
    threshold: "100",
    intervalMinutes: "1",
    title: "价格提醒",
  },
};

function template(id: string): TaskTemplate {
  const found = findTemplate(id);
  if (!found) throw new Error(`missing template ${id}`);
  return found;
}

function valuesFor(tpl: TaskTemplate): TemplateParamValues {
  return { ...defaultParamValues(tpl, t), ...SAMPLE_VALUES[tpl.id] };
}

function instantiate(tpl: TaskTemplate, values = valuesFor(tpl)): TaskDefinition {
  return instantiateTemplate(tpl, values, { t, now: NOW, timezone: "Asia/Shanghai" });
}

/** 前端镜像 Rust `validate_graph_structure` 的结构性红线。 */
function assertStructurallyValid(graph: TaskGraph) {
  const ids = graph.nodes.map((node) => node.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(graph.nodes.filter((node) => node.type === "start")).toHaveLength(1);
  expect(graph.nodes.filter((node) => node.type === "end")).toHaveLength(1);
  for (const edge of graph.edges) {
    expect(ids).toContain(edge.from);
    expect(ids).toContain(edge.to);
  }
  const indegree = new Map(ids.map((id) => [id, 0]));
  for (const edge of graph.edges) indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  const queue = ids.filter((id) => indegree.get(id) === 0);
  let visited = 0;
  while (queue.length > 0) {
    const id = queue.pop()!;
    visited += 1;
    for (const edge of graph.edges.filter((e) => e.from === id)) {
      const next = (indegree.get(edge.to) ?? 1) - 1;
      indegree.set(edge.to, next);
      if (next === 0) queue.push(edge.to);
    }
  }
  expect(visited).toBe(ids.length);
  const { nodes } = taskGraphToFlow(graph);
  expect(auditGraphVarRefs(nodes).size).toBe(0);
  expect(JSON.stringify(graph)).not.toMatch(/\$(json|text)?\[/);
}

beforeEach(() => {
  invokeCommandMock.mockReset();
  invokeCmdMock.mockReset();
  notifyMock.mockClear();
});

describe("内置模板目录", () => {
  it("三个模板都通过 schema 守卫，带 id / version / token 标记 / 权限 / 参数", () => {
    expect(BUILTIN_TEMPLATES.map((tpl) => tpl.id)).toEqual([
      "daily-reminder",
      "monthly-bill-reminder",
      "price-monitor",
    ]);
    for (const tpl of BUILTIN_TEMPLATES) {
      expect(tpl.version).toBeGreaterThanOrEqual(1);
      expect(tpl.tokenCost).toBe("none");
      expect(tpl.params.length).toBeGreaterThan(0);
    }
  });

  it("守卫拒绝字段不全或消耗 token 的模板", () => {
    const base = { ...template("daily-reminder") };
    expect(parseTaskTemplate({ ...base, tokenCost: "llm" })).toBeNull();
    expect(parseTaskTemplate({ ...base, version: 0 })).toBeNull();
    expect(
      parseTaskTemplate({ ...base, params: [{ id: "x", type: "bogus", labelKey: "k" }] }),
    ).toBeNull();
    expect(parseTaskTemplate("nope")).toBeNull();
  });
});

describe.each(BUILTIN_TEMPLATES.map((tpl) => [tpl.id, tpl] as const))("模板 %s", (_id, tpl) => {
  it("实例化出的 graph 通过结构校验，且能经画布适配器往返", () => {
    const def = instantiate(tpl);
    assertStructurallyValid(def.graph);
    const { nodes, edges } = taskGraphToFlow(def.graph);
    expect(() => flowToTaskGraph(nodes, edges)).not.toThrow();
    expect(def.enabled).toBe(true);
    expect(def.schedule).not.toBeNull();
  });

  it("不含 llm / agent 节点；实际权限是声明权限的子集", () => {
    const def = instantiate(tpl);
    for (const node of def.graph.nodes) {
      expect(TOKEN_CONSUMING_NODE_TYPES).not.toContain(node.type);
    }
    for (const permission of graphPermissions(def.graph)) {
      expect(tpl.permissions).toContain(permission);
    }
  });

  it("必填参数为空时拒绝实例化", () => {
    const required = tpl.params.find((param) => param.required && param.type !== "notifyTarget");
    expect(required).toBeDefined();
    const values = { ...valuesFor(tpl), [required!.id]: "" };
    expect(() => instantiate(tpl, values)).toThrow(TemplateParamsError);
  });

  it("远端渠道目标把 notify 换成同 id 的 remote 节点", () => {
    const values: TemplateParamValues = {
      ...valuesFor(tpl),
      target: { kind: "remote", provider: "lark", accountId: "cli_x", peerId: "oc_1" },
    };
    const def = instantiate(tpl, values);
    const remote = def.graph.nodes.find((node) => node.id === "notify");
    expect(remote?.type).toBe("remote");
    expect(def.graph.nodes.some((node) => node.type === "notify")).toBe(false);
    assertStructurallyValid(def.graph);
    // 未选会话的远端目标被拒。
    const missingPeer: TemplateParamValues = {
      ...values,
      target: { kind: "remote", provider: "lark", accountId: "cli_x", peerId: "" },
    };
    expect(() => instantiate(tpl, missingPeer)).toThrow(TemplateParamsError);
  });
});

describe("参数校验", () => {
  const monthly = template("monthly-bill-reminder");
  const price = template("price-monitor");
  const reject = (tpl: TaskTemplate, patch: TemplateParamValues, id: string, code: string) => {
    try {
      instantiate(tpl, { ...valuesFor(tpl), ...patch });
    } catch (error) {
      expect(error).toBeInstanceOf(TemplateParamsError);
      expect((error as TemplateParamsError).errors[id]).toBe(code);
      return;
    }
    throw new Error("应拒绝");
  };

  it("每月模板：几号 1-31、提前 0-28、时间 HH:mm", () => {
    reject(monthly, { day: "0" }, "day", PARAM_ERROR.RANGE);
    reject(monthly, { day: "32" }, "day", PARAM_ERROR.RANGE);
    reject(monthly, { day: "1.5" }, "day", PARAM_ERROR.INTEGER);
    reject(monthly, { leadDays: "29" }, "leadDays", PARAM_ERROR.RANGE);
    reject(monthly, { time: "25:00" }, "time", PARAM_ERROR.TIME);
  });

  it("行情监控：URL 只收 http(s)、阈值是数字、比较方向在枚举内、间隔 >= 1", () => {
    reject(price, { url: "file:///etc/passwd" }, "url", PARAM_ERROR.URL);
    reject(price, { url: "not a url" }, "url", PARAM_ERROR.URL);
    reject(price, { threshold: "abc" }, "threshold", PARAM_ERROR.NUMBER);
    reject(price, { operator: "contains" }, "operator", PARAM_ERROR.ENUM);
    reject(price, { intervalMinutes: "0" }, "intervalMinutes", PARAM_ERROR.RANGE);
    reject(price, { valuePath: "{{fetch.body}}" }, "valuePath", PARAM_ERROR.VAR_REF);
  });

  it("每月 31 号写成 daily + monthly 前缀", () => {
    expect(instantiate(monthly).schedule).toEqual({
      kind: "daily",
      expr: "monthly:31@3@09:00",
      timezone: "Asia/Shanghai",
    });
    expect(instantiate(template("daily-reminder")).schedule?.expr).toBe("09:30");
    expect(instantiate(price).schedule).toMatchObject({ kind: "interval", expr: "1" });
  });

  it("取值路径以 JSON 字面量写进代码节点，不做字符串拼接", () => {
    const def = instantiate(price, { ...valuesFor(price), valuePath: 'a"];alert(1);//' });
    const code = def.graph.nodes.find((node) => node.id === "extract");
    expect(code?.type === "code" && code.config.code).toContain(
      `const path = ${JSON.stringify('a"];alert(1);//')};`,
    );
  });
});

describe("行情监控运行（HTTP mock）", () => {
  const price = template("price-monitor");
  const quote = (value: number) => ({
    status: 200,
    headers: {},
    body: JSON.stringify({ data: { items: [{ price: value }] } }),
    truncated: false,
  });
  // JS 代码节点经宿主执行（Q-265 甲），这里用替身按宿主口径跑取值片段。
  beforeEach(() => {
    invokeCmdMock.mockImplementation(runSnippetLikeHost);
  });

  it("超过阈值时发通知", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FLOW_HTTP_REQUEST) return quote(120);
      throw new Error(`unexpected ${cmd}`);
    });
    const record = await runTaskNow(instantiate(price));
    expect(record.status).toBe("succeeded");
    expect(invokeCommandMock).toHaveBeenCalledWith(CMD.FLOW_HTTP_REQUEST, {
      input: expect.objectContaining({ method: "GET", url: "https://api.example.com/quote" }),
    });
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock.mock.calls[0]).toEqual(expect.arrayContaining(["价格提醒", "120 > 100"]));
  });

  it("未达阈值时不通知，notify 记为 skipped", async () => {
    invokeCommandMock.mockResolvedValue(quote(80));
    const record = await runTaskNow(instantiate(price));
    expect(record.status).toBe("succeeded");
    expect(notifyMock).not.toHaveBeenCalled();
    expect(record.nodeRuns?.find((run) => run.nodeId === "notify")?.status).toBe("skipped");
  });

  it("取值路径不存在时任务失败而不是静默通过", async () => {
    invokeCommandMock.mockResolvedValue({ ...quote(1), body: JSON.stringify({ other: 1 }) });
    const record = await runTaskNow(instantiate(price));
    expect(record.status).toBe("failed");
    expect(notifyMock).not.toHaveBeenCalled();
  });
});

describe("落盘与后续修改复用 task_save", () => {
  it("确认后经 task_save 创建；改参数沿用 id 再 task_save", async () => {
    invokeCmdMock.mockResolvedValue(undefined);
    const tpl = template("daily-reminder");
    const created = instantiate(tpl);
    await saveTemplateTask(created);
    const updated = instantiateTemplate(
      tpl,
      { ...valuesFor(tpl), time: "10:00" },
      { t, taskId: created.id, createdAt: created.createdAt },
    );
    await saveTemplateTask(updated);
    expect(invokeCmdMock).toHaveBeenCalledTimes(2);
    for (const [cmd, args] of invokeCmdMock.mock.calls) {
      expect(cmd).toBe(CMD.TASK_SAVE);
      expect(args.scopeToken).toBeTruthy();
    }
    const saved = invokeCmdMock.mock.calls[1][1].definition as TaskDefinition;
    expect(saved.id).toBe(created.id);
    expect(saved.schedule?.expr).toBe("10:00");
  });

  it("停用走 taskStore.toggleEnabled → task_save(enabled=false)", async () => {
    const created = instantiate(template("monthly-bill-reminder"));
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.TASK_GET) return created;
      if (cmd === CMD.TASK_LIST || cmd === CMD.TASK_RUN_LIST) return [];
      return undefined;
    });
    await useTaskStore.getState().toggleEnabled(created.id);
    const save = invokeCmdMock.mock.calls.find(([cmd]) => cmd === CMD.TASK_SAVE);
    expect(save?.[1].definition.enabled).toBe(false);
    expect(save?.[1].definition.schedule.expr).toBe("monthly:31@3@09:00");
  });
});
