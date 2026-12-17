/**
 * Flow 节点注册框架（P2 Flow 独立化）。
 *
 * Flow 域只提供**组装接口**，不持有任何场景的节点全集：
 * - [`buildNodeTypes`]：把节点定义列表组装成 nodeType → def 查表；
 * - [`PaletteGroup`]：palette 分组的形状约定，各场景域用
 *   "通用节点 + 本域节点包"组装自己的 palette（设计 §4.3 规则 2）；
 * - [`computeEffectiveOutputs`]：start 节点动态输出端口推导（start 属
 *   Flow 通用节点，故该逻辑归 Flow 域）。
 *
 * 通用节点定义本体见 `../nodes/defs`，场景专属节点定义留在各场景域。
 */
import type { NodeTypeDefinition, PortDefinition, StartFieldDef } from "../../../types/workflow";

export interface PaletteGroup {
  labelKey: string;
  types: readonly string[];
}

export function buildNodeTypes(
  defs: readonly NodeTypeDefinition[],
): Record<string, NodeTypeDefinition> {
  return Object.fromEntries(defs.map((d) => [d.type, d]));
}

const FIELD_TYPE_TO_DATA_TYPE: Record<string, PortDefinition["dataType"]> = {
  text: "text",
  paragraph: "text",
  select: "text",
  number: "number",
  checkbox: "boolean",
  json: "object",
};

/**
 * 按节点定义 + 运行时 config 推导有效输出端口。
 *
 * 仅 `start` 节点有动态端口（自定义 fields 追加为输出）；其余节点原样
 * 返回定义中的 outputs。语义与拆分前 `getEffectiveOutputs` 完全一致。
 */
export function computeEffectiveOutputs(
  def: NodeTypeDefinition | undefined,
  config: Record<string, unknown>,
): PortDefinition[] {
  if (!def) return [];
  if (def.type !== "start") return def.outputs;

  const fields = (config.fields ?? []) as StartFieldDef[];
  const dynamic: PortDefinition[] = fields.map((f) => ({
    id: f.id,
    label: f.label || f.id,
    dataType: FIELD_TYPE_TO_DATA_TYPE[f.type] ?? "text",
    cardinality: "single" as const,
    required: false,
  }));
  return [...def.outputs, ...dynamic];
}
