/**
 * 图节点输入 / 输出端口词典（任务闭集 + 双域共享节点的静态口）。
 *
 * 节点 spec 用 `port(id)` 引用本表，避免每个 def 重复写 labelKey / dataType。
 * 个别节点可 override（例如 llm 的 `data` 收 object，notify 的 `input` 收文本）。
 *
 * **端口真源当前就是本文件**：`protocol/node-v1/registry.json` 的 `input_ports` /
 * `output_ports` 全部为空数组，没有任何测试覆盖这个落差。"NodeSpec 真源在 Host"这句话对
 * config / runtime / permissions / policy 成立，**对端口不成立**——F7 让节点包声明端口之前，
 * 不得假定 Host 是端口真源（见 `docs/F1-DataType选型决策.md` §9）。
 */
import type { DataType, PortDefinition } from "../../../../types/workflow";

export interface PortMeta {
  labelKey: string;
  dataType: DataType;
  /** 仅当 `dataType === "list"` 时有意义。 */
  elementType?: Exclude<DataType, "list">;
  required?: boolean;
  /**
   * 端口**扇入度**：`list` 表示允许多条边汇入同一个口（variable_aggregator 的
   * `inputs`），`single` 表示只收一条边。
   *
   * 注意这与"值本身是数组"是两个正交概念，当前挤在同一个字段的印象里：
   * `items` 是 `single` + 数组值（一条边，值是列表），`inputs` 是 `list` + 逐条值。
   * F1 引入容器类型后，"值是数组"由 `elementType` 承接，本字段只表达扇入度。
   */
  cardinality?: PortDefinition["cardinality"];
}

export const PORT_CATALOG = {
  trigger: { labelKey: "port.trigger", dataType: "trigger" },
  result: { labelKey: "port.result", dataType: "any" },
  context: { labelKey: "port.context", dataType: "text", required: false },
  prompt: { labelKey: "port.prompt", dataType: "text", required: false },
  // `any` 而非 `object`：condition 对任意上游值做比较（判断文本是否为空等），收窄会破坏现有用法。
  data: { labelKey: "port.data", dataType: "any" },
  image: { labelKey: "port.image", dataType: "image", required: false },
  video: { labelKey: "port.video", dataType: "video", required: false },
  text: { labelKey: "port.text", dataType: "text" },
  structured: { labelKey: "port.structured", dataType: "object" },
  // 这两个口的值是 condition 输入的原值透传（`runners/condition.ts`），正确类型是"与输入
  // 同型"——一个类型变量，当前类型系统表达不了，`any` 是正确近似而非遗漏。控制流门控走
  // `__activePorts` 旁路，与 dataType 无关，所以不存在可由类型系统施加的约束。
  true: { labelKey: "port.true", dataType: "any" },
  false: { labelKey: "port.false", dataType: "any" },
  input: { labelKey: "port.input", dataType: "any" },
  output: { labelKey: "port.output", dataType: "any" },
  body: { labelKey: "port.body", dataType: "text" },
  status_code: { labelKey: "port.status_code", dataType: "number" },
  headers: { labelKey: "port.headers", dataType: "object" },
  stdout: { labelKey: "port.stdout", dataType: "text" },
  summary: { labelKey: "port.summary", dataType: "text" },
  items: { labelKey: "port.items", dataType: "list", elementType: "any", required: false },
  results: { labelKey: "port.results", dataType: "list", elementType: "any" },
  count: { labelKey: "port.count", dataType: "number" },
  passes: { labelKey: "port.passes", dataType: "number" },
  inputs: { labelKey: "port.inputs", dataType: "any", required: false, cardinality: "list" },
} as const satisfies Record<string, PortMeta>;

export type PortId = keyof typeof PORT_CATALOG;

export function p(
  id: string,
  labelKey: string,
  dataType: Exclude<DataType, "list">,
  required = true,
  cardinality: PortDefinition["cardinality"] = "single",
): PortDefinition {
  return { id, label: labelKey, dataType, cardinality, required };
}

/**
 * 声明容器端口。元素类型独立成参，是为了让"这个口装的是什么"在调用处一眼可见——
 * 旧的 `asset_list` 被当成泛型列表滥用（`storyboard.prompts` 实为文本列表却标着资产列表）。
 *
 * 缺省的 `any` **只留给元素类型是类型变量的口**（`forEach.list` / `forEach.results` 装什么
 * 取决于被迭代的东西，与 `condition.true` / `data` 同理）。域内口一律写明元素类型，否则容器
 * 类型对容器节点不提供任何检查。
 */
export function pList(
  id: string,
  labelKey: string,
  elementType: Exclude<DataType, "list"> = "any",
  required = true,
): PortDefinition {
  return { id, label: labelKey, dataType: "list", elementType, cardinality: "single", required };
}

export function port(
  id: PortId,
  overrides?: Partial<
    Pick<PortDefinition, "required" | "cardinality" | "dataType" | "elementType">
  > & {
    labelKey?: string;
  },
): PortDefinition {
  const meta: PortMeta = PORT_CATALOG[id];
  const dataType = overrides?.dataType ?? meta.dataType;
  const elementType = overrides?.elementType ?? meta.elementType;
  return {
    id,
    label: overrides?.labelKey ?? meta.labelKey,
    dataType,
    ...(dataType === "list" ? { elementType: elementType ?? "any" } : {}),
    cardinality: overrides?.cardinality ?? meta.cardinality ?? "single",
    required: overrides?.required ?? meta.required ?? true,
  };
}

export function nodePortIds(def: {
  inputs: Array<{ id: string }>;
  outputs: Array<{ id: string }>;
}): { inputs: string[]; outputs: string[] } {
  return {
    inputs: def.inputs.map((item) => item.id),
    outputs: def.outputs.map((item) => item.id),
  };
}
