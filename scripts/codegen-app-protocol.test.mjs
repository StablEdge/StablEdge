import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  checkAppProtocols,
  generateAppProtocols,
  generateProtocolOutputs,
} from "./codegen-app-protocol.mjs";

const MEMORY_OUTPUT_PATHS = [
  "src-tauri/src/recall/generated_memory_contract.rs",
  "python/app/recall/generated_memory_contract.py",
];
const SETTLEMENT_OUTPUT_PATHS = [
  "src-tauri/src/governance/generated_settlement.rs",
  "python/app/quota/generated_settlement.py",
];
const REGISTRY = JSON.parse(await readFile("protocol/registry.json", "utf8"));
const OUTPUT_PATHS = REGISTRY.contracts.flatMap((contract) =>
  [contract.outputs.typescript, contract.outputs.rust, contract.outputs.python].filter(Boolean),
);

test("application protocol codegen accepts an empty registry", async () => {
  const outputs = await generateProtocolOutputs({ format_version: 1, contracts: [] }, async () => {
    throw new Error("an empty registry must not load schemas");
  });

  assert.equal(outputs.size, 0);
});

test("application protocol codegen is deterministic", async () => {
  const firstOutputs = await generateAppProtocols();
  const firstContents = await Promise.all(OUTPUT_PATHS.map((path) => readFile(path, "utf8")));
  const secondOutputs = await generateAppProtocols();
  const secondContents = await Promise.all(OUTPUT_PATHS.map((path) => readFile(path, "utf8")));

  assert.deepEqual(firstOutputs, OUTPUT_PATHS);
  assert.deepEqual(secondOutputs, OUTPUT_PATHS);
  assert.deepEqual(secondContents, firstContents);
  assert.deepEqual(await checkAppProtocols(), OUTPUT_PATHS);
});

test("nullable memory fields stay aligned across generated runtimes", async () => {
  await generateAppProtocols();
  const [rust, python] = await Promise.all(
    MEMORY_OUTPUT_PATHS.map((path) => readFile(path, "utf8")),
  );
  assert.equal(rust.includes("pub workspace_uuid: Option<String>"), true);
  assert.equal(python.includes("workspace_uuid: str | None"), true);
});

test("memory limits are generated from one contract for every runtime", async () => {
  await generateAppProtocols();
  const [rust, python, typescript] = await Promise.all(
    [...MEMORY_OUTPUT_PATHS, "src/generated/memoryProtocol.ts"].map((path) =>
      readFile(path, "utf8"),
    ),
  );
  assert.equal(rust.includes("pub const MEMORY_DEEP_MAX_CHARS: usize = 200;"), true);
  assert.equal(python.includes("MEMORY_DEEP_MAX_CHARS = 200"), true);
  assert.equal(typescript.includes("export const MEMORY_DEEP_MAX_CHARS = 200 as const;"), true);
  assert.equal(rust.includes("pub kind: MemoryKind"), true);
});

test("x-constants rejects non-integer limits", async () => {
  const registry = {
    format_version: 1,
    contracts: [
      {
        id: "bad-v1",
        protocol_version: "1.0",
        schema: "bad.json",
        type_name: "Bad",
        outputs: { rust: "bad.rs", python: "bad.py" },
      },
    ],
  };
  const schema = {
    title: "Bad",
    type: "object",
    additionalProperties: false,
    required: ["schema_version"],
    properties: { schema_version: { type: "integer", const: 1 } },
    "x-constants": { LIMIT: 1.5 },
  };
  await assert.rejects(
    generateProtocolOutputs(registry, async () => schema),
    /x-constants\.LIMIT must be a non-negative integer/,
  );
});

const NESTED_REGISTRY = {
  format_version: 1,
  contracts: [
    {
      id: "nested-v1",
      protocol_version: "1.0",
      schema: "nested.json",
      type_name: "Outer",
      outputs: { typescript: "nested.ts", rust: "nested.rs", python: "nested.py" },
    },
  ],
};

function nestedSchema(overrides = {}) {
  return {
    title: "Outer",
    type: "object",
    additionalProperties: false,
    $defs: {
      Leaf: {
        type: "object",
        additionalProperties: false,
        required: ["name"],
        properties: { name: { type: "string" }, size: { type: "integer", minimum: 0 } },
      },
    },
    required: ["schema_version"],
    properties: {
      schema_version: { type: "integer", const: 1 },
      leaf: { anyOf: [{ $ref: "#/$defs/Leaf" }, { type: "null" }] },
      leaves: { type: "array", maxItems: 3, items: { $ref: "#/$defs/Leaf" } },
      note: { type: "string" },
    },
    ...overrides,
  };
}

test("optional fields, nested $defs objects and arrays render for every runtime", async () => {
  const outputs = await generateProtocolOutputs(NESTED_REGISTRY, async () => nestedSchema());
  const typescript = outputs.get("nested.ts");
  const rust = outputs.get("nested.rs");
  const python = outputs.get("nested.py");

  assert.match(typescript, /export interface Leaf \{\n {2}name: string;\n {2}size\?: number;\n\}/);
  assert.match(typescript, / {2}leaf\?: Leaf \| null;/);
  assert.match(typescript, / {2}leaves\?: Leaf\[\];/);
  assert.match(typescript, / {2}note\?: string;/);

  assert.match(rust, /pub struct Leaf \{/);
  assert.match(
    rust,
    /#\[serde\(default, skip_serializing_if = "Option::is_none"\)\]\n {4}#\[specta\(optional\)\]\n {4}pub leaf: Option<Leaf>,/,
  );
  assert.match(
    rust,
    /#\[serde\(default, skip_serializing_if = "Vec::is_empty"\)\]\n {4}#\[specta\(optional\)\]\n {4}pub leaves: Vec<Leaf>,/,
  );
  assert.match(rust, /pub note: Option<String>,/);
  assert.match(rust, /pub size: Option<i64>,/);
  assert.match(rust, /if self\.leaves\.len\(\) > 3 \{/);
  assert.match(rust, /for value in &self\.leaves \{\n {12}value\.validate\(\)/);
  assert.equal(rust.includes("self.size <"), false, "optional fields skip required-only checks");

  assert.match(python, /from typing import Literal, NotRequired, TypedDict/);
  assert.match(python, /class Leaf\(TypedDict\):\n {4}name: str\n {4}size: NotRequired\[int\]/);
  assert.match(python, / {4}leaf: NotRequired\[Leaf \| None\]/);
  assert.match(python, / {4}leaves: NotRequired\[list\[Leaf\]\]/);
});

test("$ref must point at an earlier $defs entry", async () => {
  const schema = nestedSchema();
  schema.properties.leaf = { $ref: "#/$defs/Missing" };
  await assert.rejects(
    generateProtocolOutputs(NESTED_REGISTRY, async () => schema),
    /references an unknown or later \$defs entry: Missing/,
  );
});

test("$defs entries must be closed objects", async () => {
  const schema = nestedSchema();
  schema.$defs.Leaf.additionalProperties = true;
  await assert.rejects(
    generateProtocolOutputs(NESTED_REGISTRY, async () => schema),
    /\$defs\.Leaf schema must be a closed object/,
  );
});

test("html annotation optional styles and targets keep old markers valid", async () => {
  await generateAppProtocols();
  const [typescript, rust, python] = await Promise.all(
    [
      "src/generated/htmlAnnotationProtocol.ts",
      "src-tauri/src/html_annotation/generated_contract.rs",
      "python/app/api/agent/generated_html_annotation.py",
    ].map((path) => readFile(path, "utf8")),
  );
  assert.equal(typescript.includes("  styles?: HtmlAnnotationStyles | null;"), true);
  assert.equal(typescript.includes("  targets?: HtmlAnnotationTarget[];"), true);
  assert.equal(rust.includes("pub targets: Vec<HtmlAnnotationTarget>,"), true);
  assert.equal(rust.includes("pub const HTML_ANNOTATION_MAX_TARGETS: usize = 8;"), true);
  assert.equal(python.includes("styles: NotRequired[HtmlAnnotationStyles | None]"), true);
  assert.equal(python.includes("HTML_ANNOTATION_STYLE_VALUE_MAX_CHARS = 120"), true);
});

function singleContract(schema) {
  return {
    registry: {
      format_version: 1,
      contracts: [
        {
          id: "probe-v1",
          protocol_version: "1.0",
          schema: "probe.json",
          type_name: "Probe",
          outputs: { rust: "probe.rs", python: "probe.py", typescript: "probe.ts" },
        },
      ],
    },
    load: async () => schema,
  };
}

function probeSchema(extra = {}) {
  return {
    title: "Probe",
    type: "object",
    additionalProperties: false,
    required: ["schema_version", "body"],
    properties: {
      schema_version: { type: "integer", const: 1 },
      body: { type: "object", ...extra },
    },
  };
}

async function renderProbe(schema) {
  const { registry, load } = singleContract(schema);
  const outputs = await generateProtocolOutputs(registry, load);
  return {
    rust: outputs.get("probe.rs"),
    python: outputs.get("probe.py"),
    ts: outputs.get("probe.ts"),
  };
}

test("schemas without x-fields or optional properties render exactly as before", async () => {
  const { rust, python, ts } = await renderProbe(probeSchema());
  for (const text of [rust, python, ts]) {
    assert.equal(text.includes("_FIELD"), false);
  }
  assert.equal(python.includes("NotRequired"), false);
  assert.equal(python.includes("Mapping"), false);
  assert.equal(rust.includes("x_field_"), false);
  assert.equal(rust.includes("Option<"), false);
  assert.equal(python.includes("from typing import Literal, TypedDict"), true);
});

test("x-fields generate typed accessors, constants and NotRequired members", async () => {
  const { rust, python, ts } = await renderProbe(
    probeSchema({
      "x-fields": {
        flag: { type: "boolean", description: "a flag" },
        stamp: { type: "integer", description: "a stamp" },
        label: { type: "string", description: "a label" },
      },
    }),
  );
  assert.equal(python.includes('BODY_FLAG_FIELD = "flag"'), true);
  assert.equal(python.includes("class ProbeBodyFields(TypedDict):"), true);
  assert.equal(python.includes("    flag: NotRequired[bool]"), true);
  assert.equal(python.includes("    stamp: NotRequired[int]"), true);
  assert.equal(python.includes("def body_flag(body: Mapping[str, object]) -> bool | None:"), true);
  // bool 是 int 的子类：整型 accessor 必须把 True 拒成 None，不然 `true` 会被读成 1。
  assert.equal(python.includes("isinstance(value, int) and not isinstance(value, bool)"), true);
  assert.equal(rust.includes('pub const BODY_FLAG_FIELD: &str = "flag";'), true);
  assert.equal(rust.includes("pub fn body_flag(&self) -> Option<bool> {"), true);
  assert.equal(rust.includes("pub fn body_stamp(&self) -> Option<i64> {"), true);
  assert.equal(rust.includes("pub fn body_label(&self) -> Option<&str> {"), true);
  assert.equal(rust.includes("pub fn set_body_flag(&mut self, value: bool) -> bool {"), true);
  // 结构体形状不变：父字段仍是 free-form，现有字面量构造点不受影响。
  assert.equal(rust.includes("pub body: serde_json::Value,"), true);
  assert.equal(rust.includes("mod x_field_tests"), true);
  assert.equal(ts.includes('export const BODY_FLAG_FIELD = "flag" as const;'), true);
});

test("x-field accessors reject values of the wrong type", async () => {
  const { python } = await renderProbe(
    probeSchema({
      "x-fields": {
        flag: { type: "boolean", description: "a flag" },
        stamp: { type: "integer", description: "a stamp" },
        label: { type: "string", description: "a label" },
      },
    }),
  );
  // 只用 node 跑生成出来的判定式：把 Python 的 isinstance 换成 JS 等价物会失真，所以这里
  // 校验的是判定式本身逐字存在，类型不符返回 None 的行为由 Rust 生成测试与 pytest 锁住。
  assert.match(
    python,
    /value = body\.get\(BODY_FLAG_FIELD\)\n {4}return value if isinstance\(value, bool\) else None/,
  );
  assert.match(
    python,
    /value = body\.get\(BODY_LABEL_FIELD\)\n {4}return value if isinstance\(value, str\) else None/,
  );
  const { rust } = await renderProbe(
    probeSchema({ "x-fields": { flag: { type: "boolean", description: "a flag" } } }),
  );
  assert.equal(rust.includes("let typed = value.as_bool();"), true);
  assert.equal(rust.includes("x_field_mismatch(key);"), true);
  assert.equal(rust.includes('assert!(x_field_set(&mut parent, key, "1".into()));'), true);
});

test("x-fields are rejected on non-object properties and with unsupported types", async () => {
  const onString = probeSchema();
  onString.properties.body = {
    type: "string",
    "x-fields": { a: { type: "string", description: "d" } },
  };
  await assert.rejects(renderProbe(onString), /x-fields is only allowed on object properties/);
  await assert.rejects(
    renderProbe(probeSchema({ "x-fields": { a: { type: "object", description: "d" } } })),
    /x-field type must be string, integer or boolean/,
  );
  await assert.rejects(
    renderProbe(probeSchema({ "x-fields": { a: { type: "string" } } })),
    /description must be a non-empty string/,
  );
});

test("optional scalar properties become Option / NotRequired / ?:", async () => {
  const schema = probeSchema();
  schema.properties.since = { type: "integer", minimum: 0 };
  schema.properties.reason = { type: "string", minLength: 1 };
  const { rust, python, ts } = await renderProbe(schema);
  assert.equal(
    rust.includes(
      '#[serde(default, skip_serializing_if = "Option::is_none")]\n    pub since: Option<i64>,',
    ),
    true,
  );
  assert.equal(rust.includes("pub reason: Option<String>,"), true);
  assert.equal(rust.includes("if self.since.is_some_and(|value| value < 0) {"), true);
  assert.equal(rust.includes("if is_blank(&self.reason) {"), true);
  assert.equal(python.includes("    since: NotRequired[int]"), true);
  assert.equal(ts.includes("  since?: number;"), true);
  // 可选的 object / array 不支持：Rust 侧没有自然的空值，宁可拒绝也不生成一个含糊的形状。
  const bad = probeSchema();
  bad.required = ["schema_version"];
  await assert.rejects(
    renderProbe(bad),
    /may only be optional when it is a plain string, integer or boolean/,
  );
});

test("channel-v1 x-fields are generated for both connector runtimes", async () => {
  await generateAppProtocols();
  const [inboundRs, inboundPy, outboundRs, outboundPy] = await Promise.all(
    [
      "src-tauri/src/channel/generated_inbound.rs",
      "python/connector_app/generated_inbound.py",
      "src-tauri/src/channel/generated_outbound.rs",
      "python/connector_app/generated_outbound.py",
    ].map((path) => readFile(path, "utf8")),
  );
  assert.equal(inboundRs.includes("pub fn message_mentioned(&self) -> Option<bool> {"), true);
  assert.equal(inboundRs.includes("pub fn message_backfill(&self) -> Option<bool> {"), true);
  assert.equal(inboundRs.includes("pub fn message_create_time_ms(&self) -> Option<i64> {"), true);
  assert.equal(inboundRs.includes("pub fn message_root_id(&self) -> Option<&str> {"), true);
  assert.equal(inboundPy.includes('MESSAGE_MENTIONED_FIELD = "mentioned"'), true);
  assert.equal(outboundRs.includes("pub fn message_dedupe_key(&self) -> Option<&str> {"), true);
  assert.equal(
    outboundRs.includes("pub fn set_message_reply_in_thread(&mut self, value: bool) -> bool {"),
    true,
  );
  assert.equal(outboundPy.includes('MESSAGE_DEDUPE_KEY_FIELD = "dedupe_key"'), true);
});

test("quota settlement nullable integers stay aligned", async () => {
  await generateAppProtocols();
  const [rust, python] = await Promise.all(
    SETTLEMENT_OUTPUT_PATHS.map((path) => readFile(path, "utf8")),
  );
  assert.equal(rust.includes("pub actual_units: Option<i64>"), true);
  assert.equal(rust.includes("value < 1"), true);
  assert.equal(python.includes("actual_units: int | None"), true);
});
