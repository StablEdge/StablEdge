/**
 * 由 GUI 壳协议真相源生成两样东西（纯函数，不读写文件）：
 *
 * - {@link renderSchema}：一整份 JSON Schema 2020-12。每个方法的参数和应答、每个事件和帧的 `data` 各成一个
 *   `$defs` 条目，`x-methods` / `x-events` / `x-frames` 是按线上名的索引，壳作者拿去喂代码生成器。
 * - {@link renderSections}：`docs/GUI壳协议.md` 里 `generated:` 标记夹住的各段。
 */

import { REF_PREFIX } from "./validate.mjs";

export const SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";
export const EXAMPLE_LANGUAGE = "python";
const BYTES_PER_MIB = 1024 * 1024;
const GENERATED_NOTE =
  "生成文件，勿手改：真相源 docs/app-shell/app-shell-v1.source.json，" +
  "生成脚本 scripts/gen-app-shell-schema.mjs。";

/** 段名；顺序即文档里出现的顺序。 */
export const SECTION_NAMES = [
  "app-shell-version",
  "app-shell-methods",
  "app-shell-events",
  "app-shell-frames",
  "app-shell-defs",
  "app-shell-errors",
  "app-shell-exit-codes",
  "app-shell-example",
];

const ref = (name) => ({ $ref: `${REF_PREFIX}${name}` });
const withExamples = (schema, examples) =>
  examples.length > 0 ? { ...schema, examples } : { ...schema };

/** 真相源 → JSON Schema 对象。 */
export function renderSchema(source) {
  const defs = { ...source.$defs };
  const methods = {};
  for (const [name, method] of Object.entries(source.methods)) {
    const examples = method.examples ?? [];
    defs[`method.${name}.params`] = withExamples(
      method.params,
      examples.map((example) => example.params),
    );
    defs[`method.${name}.result`] = withExamples(
      method.result,
      examples.map((example) => example.result),
    );
    methods[name] = {
      description: method.summary,
      params: ref(`method.${name}.params`),
      result: ref(`method.${name}.result`),
    };
  }
  const index = (kind, items, extra) =>
    Object.fromEntries(
      Object.entries(items).map(([name, item]) => {
        defs[`${kind}.${name}`] = withExamples(item.data, item.examples ?? []);
        const description = item.summary ?? item.concept;
        return [name, { description, data: ref(`${kind}.${name}`), ...extra }];
      }),
    );
  const events = index("event", source.events, {});
  const forwarderEvents = index("event", source.forwarder.events, { "x-source": "forwarder" });
  const frames = index("frame", source.frames, {});
  return {
    $schema: SCHEMA_DIALECT,
    $id: `${source.id}.schema.json`,
    title: source.title,
    description: GENERATED_NOTE,
    "x-protocol-version": source.since_protocol_version,
    "x-capability": source.capability,
    "x-methods": methods,
    "x-events": { ...events, ...forwarderEvents },
    "x-frames": frames,
    "x-limits": Object.fromEntries(
      Object.entries(source.limits)
        .filter(([, item]) => typeof item === "object" && !Array.isArray(item))
        .map(([name, item]) => [
          name,
          { value: item.value, error_code: item.code, description: item.meaning },
        ]),
    ),
    "x-error-codes": [...source.codes, ...Object.keys(source.forwarder.codes)],
    "x-exit-codes": Object.fromEntries(
      Object.entries(source.forwarder.exit_codes).map(([name, item]) => [
        name,
        { value: item.value, description: item.meaning },
      ]),
    ),
    $defs: defs,
  };
}

/** schema 文件的完整文本（两格缩进，`\n` 结尾）。 */
export function schemaText(source) {
  return `${JSON.stringify(renderSchema(source), null, 2)}\n`;
}

const code = (text) => `\`${text}\``;
const cell = (text) =>
  String(text ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\n/g, " ");
const table = (head, rows) => [
  `| ${head.join(" | ")} |`,
  `|${head.map(() => "---").join("|")}|`,
  ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
];

/** 一个 schema 的字段简述：`a`、`b?`（带 `?` 的可选），引用写成定义名。 */
export function describeFields(schema) {
  if (!schema) return "—";
  if (schema.$ref) return `见 ${code(schema.$ref.slice(REF_PREFIX.length))}`;
  if (schema.oneOf) return schema.oneOf.map(describeFields).join(" 或 ");
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.includes("array")) return `数组，每项：${describeFields(schema.items)}`;
  if (types.includes("object")) {
    const required = new Set(schema.required ?? []);
    const keys = Object.keys(schema.properties ?? {});
    if (keys.length === 0) return "无";
    const names = keys.map((key) => code(required.has(key) ? key : `${key}?`)).join("、");
    return types.includes("null") ? `${names}（或 \`null\`）` : names;
  }
  return types.filter(Boolean).join(" | ") || "任意 JSON";
}

function versionSection(source) {
  const images = source.limits.max_images_per_turn;
  const bytes = source.limits.max_image_bytes;
  return [
    `- 协议版本：${code(source.since_protocol_version)} 起（壳发 \`client_protocol_version: "${source.since_protocol_version}"\`）`,
    `- 能力串：${code(source.capability)}（\`hello\` 应答的 \`host.capabilities\` 里没有它，就当宿主不支持本协议）`,
    `- 核心集：${Object.keys(source.methods).length} 个方法、${Object.keys(source.events).length} 个事件、${Object.keys(source.frames).length} 种帧`,
    `- 图片附件上限：每次 \`turn.send\` 最多 ${images.value} 张（超了回 ${code(images.code)}），每张最多 ${bytes.value / BYTES_PER_MIB} MiB（${bytes.value} 字节，超了回 ${code(bytes.code)}）`,
  ];
}

function methodsSection(source) {
  const rows = Object.entries(source.methods).map(([name, method]) => [
    code(name),
    method.summary,
    describeFields(method.params),
    describeFields(method.result),
  ]);
  return table(["方法", "做什么", "参数", "应答"], rows);
}

function eventsSection(source) {
  const rowsOf = (items, who) =>
    Object.entries(items).map(([name, item]) => [
      code(name),
      who,
      item.summary,
      describeFields(item.data),
    ]);
  const rows = [...rowsOf(source.events, "宿主"), ...rowsOf(source.forwarder.events, "转发器")];
  return table(["事件", "谁推", "什么时候", "`data`"], rows);
}

function framesSection(source) {
  const rows = Object.entries(source.frames).map(([name, item]) => [
    code(name),
    item.concept,
    describeFields(item.data),
  ]);
  return table(["`type`", "对应概念（Codex / Claude）", "字段"], rows);
}

function defsSection(source) {
  const rows = Object.entries(source.$defs).map(([name, schema]) => [
    code(name),
    describeFields(schema),
  ]);
  return table(["定义", "字段"], rows);
}

function errorsSection(source) {
  const forwarderRows = Object.entries(source.forwarder.codes).map(([name, item]) => [
    code(name),
    "转发器",
    `${item.meaning}${item.handling}`,
    code(source.forwarder.exit_codes[item.exit]?.value),
  ]);
  const limitMeaning = new Map(
    Object.values(source.limits)
      .filter((item) => item?.code)
      .map((item) => [item.code, item.meaning]),
  );
  const hostRows = source.codes.map((name) => [
    code(name),
    "宿主",
    limitMeaning.get(name) ?? "照桥协议 §7 处理",
    "—",
  ]);
  const head = ["错误码", "谁回", "含义与处理", "转发器随后的退出码"];
  return table(head, [...forwarderRows, ...hostRows]);
}

function exitCodesSection(source) {
  const rows = Object.entries(source.forwarder.exit_codes).map(([name, item]) => [
    code(item.value),
    code(name),
    item.meaning,
  ]);
  return table(["退出码", "常量", "含义"], rows);
}

function exampleSection(_source, example) {
  return [`\`\`\`${EXAMPLE_LANGUAGE}`, example.replace(/\r\n/g, "\n").trimEnd(), "```"];
}

const RENDERERS = {
  "app-shell-version": versionSection,
  "app-shell-methods": methodsSection,
  "app-shell-events": eventsSection,
  "app-shell-frames": framesSection,
  "app-shell-defs": defsSection,
  "app-shell-errors": errorsSection,
  "app-shell-exit-codes": exitCodesSection,
  "app-shell-example": exampleSection,
};

/** 段名 → 段内文（不含标记行）。`example` 是示例壳源码。 */
export function renderSections(source, example) {
  return Object.fromEntries(
    SECTION_NAMES.map((name) => [name, RENDERERS[name](source, example).join("\n")]),
  );
}
