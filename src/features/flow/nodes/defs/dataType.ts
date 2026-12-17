/**
 * DataType 的运行时表示与可赋值判定（F1 / 节点包接缝 1）。
 *
 * 编译期联合类型不够用：节点包 manifest 是 JSON，端口类型是运行时才拿到的字符串，
 * 所以类型集必须有**可枚举的线上表示 + 校验器**。本文件是这套判定的唯一来源，
 * `canConnect`（连线合法性）从这里取。
 *
 * 两个旧字面量不在 `DataType` 内，只在读取路径归一化：
 * `structured → object`、`asset_list → list<any>`。存量视频图的边上带着它们
 * （`graph.json` / 版本快照 / 用户导出的 JSON），见 `docs/F1-DataType选型决策.md` §1.2。
 */
import type { DataType, PortDefinition } from "../../../../types/workflow";

export const DATA_TYPES = [
  "text",
  "number",
  "boolean",
  "object",
  "image",
  "video",
  "audio",
  "file",
  "list",
  "any",
  "trigger",
] as const satisfies readonly DataType[];

/** `image` / `video` / `audio` 都是 `file` 的子类型：一张图确实是一个文件。 */
const MEDIA_SUBTYPES_OF_FILE = ["image", "video", "audio"] as const;

/** 旧字面量 → 新形状。一个 release 周期后从此表移除，届时旧值按未知处理。 */
const LEGACY_ALIASES: Record<string, TypeRef> = {
  structured: { dataType: "object" },
  asset_list: { dataType: "list", elementType: "any" },
};

/** 端口类型引用：`elementType` 仅在 `dataType === "list"` 时有意义。 */
export interface TypeRef {
  dataType: DataType;
  elementType?: Exclude<DataType, "list">;
}

export function isDataType(raw: unknown): raw is DataType {
  return typeof raw === "string" && (DATA_TYPES as readonly string[]).includes(raw);
}

function isMediaSubtypeOfFile(type: DataType): boolean {
  return (MEDIA_SUBTYPES_OF_FILE as readonly string[]).includes(type);
}

/**
 * 解析运行时拿到的类型字面量，接受旧值并归一化；无法识别时返回 `null`
 * （调用方决定是拒绝还是兜底，不在这里替它做决定）。
 */
export function parseDataType(raw: unknown): TypeRef | null {
  if (typeof raw !== "string") return null;
  const legacy = LEGACY_ALIASES[raw];
  if (legacy) return { ...legacy };
  if (!isDataType(raw)) return null;
  return raw === "list" ? { dataType: "list", elementType: "any" } : { dataType: raw };
}

/**
 * 归一化存量图边上的 `dataType`。**永不失败**——边的类型只影响画布配色与连线校验，
 * 让一张老图因为一个认不出的字面量打不开是不可接受的，兜 `any`。
 */
export function normalizeEdgeDataType(raw: unknown): DataType {
  return parseDataType(raw)?.dataType ?? "any";
}

/**
 * 从数据构造端口定义（扩展节点的端口在编译期未知）。
 * 结构不合法即返回 `null`：`elementType` 出现在非 list 上、或嵌套 list，都算不合法。
 */
export function parsePortDefinition(raw: unknown): PortDefinition | null {
  if (typeof raw !== "object" || raw === null) return null;
  const source = raw as Record<string, unknown>;
  if (typeof source.id !== "string" || source.id === "") return null;
  if (typeof source.label !== "string") return null;

  const parsed = parseDataType(source.dataType);
  if (!parsed) return null;

  const rawElement = source.elementType;
  let elementType = parsed.elementType;
  if (rawElement !== undefined && rawElement !== null) {
    if (parsed.dataType !== "list") return null;
    const parsedElement = parseDataType(rawElement);
    if (!parsedElement || parsedElement.dataType === "list") return null;
    elementType = parsedElement.dataType;
  }

  const cardinality = source.cardinality ?? "single";
  if (cardinality !== "single" && cardinality !== "list") return null;
  const required = source.required ?? true;
  if (typeof required !== "boolean") return null;

  return {
    id: source.id,
    label: source.label,
    dataType: parsed.dataType,
    ...(parsed.dataType === "list" ? { elementType: elementType ?? "any" } : {}),
    cardinality,
    required,
  };
}

function elementOf(ref: TypeRef): DataType {
  return ref.elementType ?? "any";
}

/**
 * 源类型的值能否喂给目标类型的口。
 *
 * **`any` 的全放行必须排在 `trigger` 判定之前**，这不是历史遗留而是刻意的逃逸口：
 * `start` 只输出 `trigger`，而 `code` / `end` / `delay` / `loop` 的输入口都是 `any`，
 * 所以"几乎每张图的第一条边"都依赖 `trigger → any` 放行。同理 `any → trigger`
 * 支撑着 `condition.true → http.trigger` 这种门控写法。把 `trigger` 判定上移会同时
 * 掐死这两类连线，收益为零——控制流的正确性由 `runEngine` 的 `__activePorts` 旁路
 * 保证，与端口类型无关（见 `docs/F1-DataType选型决策.md` §5）。
 */
export function isAssignable(source: TypeRef, target: TypeRef): boolean {
  if (source.dataType === "any" || target.dataType === "any") return true;
  if (source.dataType === "trigger" || target.dataType === "trigger") {
    return source.dataType === "trigger" && target.dataType === "trigger";
  }

  if (source.dataType === "list" || target.dataType === "list") {
    if (source.dataType !== target.dataType) return false;
    const from = elementOf(source);
    const to = elementOf(target);
    return (
      from === "any" || to === "any" || from === to || (to === "file" && isMediaSubtypeOfFile(from))
    );
  }

  if (source.dataType === target.dataType) return true;
  if (target.dataType === "file" && isMediaSubtypeOfFile(source.dataType)) return true;
  // JSON 输出直接喂给文本入口：llm / template 这类消费方本来就对入参做字符串化。
  // 仅此一条隐式转换——`number → text` / `boolean → text` 不放行，否则"哪些标量能隐式
  // 转文本"会变成持续争论，而 template 节点已经覆盖了这个需求。
  if (source.dataType === "object" && target.dataType === "text") return true;
  return false;
}

/** 标量插进字符串模板一定安全，容器 / 媒体不在内（那些插进文本框没有意义）。 */
const STRINGIFIABLE: readonly DataType[] = ["number", "boolean"];

/**
 * 变量引用能否插进只接受 `allowed` 类型的输入框。
 *
 * 比 [`isAssignable`] **更宽**，因为落点不同：数据边把值原样交给下游端口，而变量引用的落点是
 * **字符串模板**（`resolveTemplateValue` 最终 `stringifyResolvedValue`）。所以数字 / 布尔插进
 * 文本框放行，而数据边上 `number → text` 仍然拒绝（决策文档 §3 刻意不开那个口子）。
 *
 * 这个判定只用来**过滤候选列表**，不是校验——用户手打 `{{node.port}}` 不受它约束。
 */
export function isReferenceable(source: TypeRef, allowed: readonly TypeRef[]): boolean {
  return allowed.some(
    (target) =>
      isAssignable(source, target) ||
      (target.dataType === "text" && STRINGIFIABLE.includes(source.dataType)),
  );
}
