/**
 * 变量引用审计：找出配置里指向「已经不存在的节点」的 `{{nodeId.portId}}`。
 *
 * 运行时判断在 `inputResolver`（引用取不到就抛「引用变量不可用」），这里是同一判断
 * 的编辑期前置——删掉一个上游节点时，别的节点配置里指向它的引用不会跟着走，静默留
 * 成死引用，只有跑到那一步才炸。保存期的同名红线在 Rust
 * `commands/task_storage/validate.rs`，两侧的模板字段清单成对维护。
 */

const VAR_REF_RE = /\{\{([^.\s}]+)\.([^}\s]+)\}\}/g;

/**
 * 会被 runner 交给 `resolveConfigString` / `resolveTemplateValue` 的配置字段
 * （键为 runner config 键）。
 *
 * 必须逐字段列：`agent.prompt`、`code.code`、`script.args`、`notify.body` 是原样
 * 下发的，里面的 `{{a.b}}` 只是字面量，一起扫会把本来能跑的图标成坏的。
 */
export const TEMPLATED_CONFIG_FIELDS: Readonly<Record<string, readonly string[]>> = {
  text_input: ["content"],
  llm: ["prompt", "system_prompt"],
  condition: ["conditions"],
  template: ["template"],
  http_request: ["url", "body", "headers"],
  iteration: ["items"],
  loop: ["break_conditions"],
};

export interface VarRef {
  /** 原文，如 `{{text_input_1.text}}`——报错要能让人直接搜到。 */
  ref: string;
  nodeId: string;
  portId: string;
}

export interface AuditNode {
  id: string;
  data: { nodeType: string; config: Record<string, unknown>; configIssues?: string[] };
}

export function collectVarRefs(value: unknown): VarRef[] {
  const refs: VarRef[] = [];
  for (const text of fieldStrings(value)) {
    for (const match of text.matchAll(VAR_REF_RE)) {
      refs.push({ ref: match[0], nodeId: match[1], portId: match[2] });
    }
  }
  return refs;
}

/** 字符串、record 的各个 value、clauses 的左右值——模板解析实际下探的层级。 */
function fieldStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    return value.flatMap((item) =>
      item !== null && typeof item === "object"
        ? [(item as { left?: unknown }).left, (item as { right?: unknown }).right].filter(
            (part): part is string => typeof part === "string",
          )
        : [],
    );
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).filter((part): part is string => typeof part === "string");
  }
  return [];
}

function subgraphNodeIds(config: Record<string, unknown>): Set<string> {
  const subgraph = config.subgraph as { nodes?: Array<{ id?: unknown }> } | undefined;
  return new Set(
    (subgraph?.nodes ?? [])
      .map((node) => node.id)
      .filter((id): id is string => typeof id === "string"),
  );
}

/**
 * 某个节点配置里的死引用。
 *
 * `loop.break_conditions` 是子图跑完后用子图 outputs 判的，所以它按子图 id 校验，
 * 其余字段按本层图的 id 校验（子图 outputs 与父图是两张表）。
 */
export function danglingVarRefs(node: AuditNode, scopeIds: Set<string>): VarRef[] {
  const fields = TEMPLATED_CONFIG_FIELDS[node.data.nodeType] ?? [];
  return fields.flatMap((field) => {
    const ids =
      node.data.nodeType === "loop" && field === "break_conditions"
        ? subgraphNodeIds(node.data.config)
        : scopeIds;
    return collectVarRefs(node.data.config[field]).filter((ref) => !ids.has(ref.nodeId));
  });
}

/** 整层图的死引用；只收有问题的节点，没问题的不进表。 */
export function auditGraphVarRefs(nodes: AuditNode[]): Map<string, VarRef[]> {
  const scopeIds = new Set(nodes.map((node) => node.id));
  const issues = new Map<string, VarRef[]>();
  for (const node of nodes) {
    const dangling = danglingVarRefs(node, scopeIds);
    if (dangling.length > 0) issues.set(node.id, dangling);
  }
  return issues;
}

/**
 * 给画布派生一份带 `configIssues` 的节点数组。
 *
 * 派生而不是写回画布状态：这是从配置算出来的东西，不该混进被拖动、被保存的那份。
 * 没问题的节点原样复用同一个对象，避免整屏节点白重渲染一遍。
 */
export function withVarRefIssues<T extends AuditNode>(nodes: T[]): T[] {
  const issues = auditGraphVarRefs(nodes);
  if (issues.size === 0) return nodes;
  return nodes.map((node) => {
    const dangling = issues.get(node.id);
    return dangling
      ? ({
          ...node,
          data: { ...node.data, configIssues: dangling.map((ref) => ref.ref) },
        } as T)
      : node;
  });
}
