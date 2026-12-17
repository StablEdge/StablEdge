import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkAgainstCode,
  checkSource,
  forwarderConsts,
  numberConsts,
} from "./app-shell/consistency.mjs";
import { describeFields, renderSchema } from "./app-shell/render.mjs";
import { unsupportedKeywords, validate } from "./app-shell/validate.mjs";
import { PATHS, run } from "./gen-app-shell-schema.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const realSource = () => JSON.parse(fs.readFileSync(path.join(repo, PATHS.source), "utf8"));

const DEFS = {
  Item: {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string" }, kind: { type: "string", enum: ["a", "b"] } },
  },
};

const FORWARDER_RS = `
pub const APP_SERVER_HOST_UNAVAILABLE: &str = "APP_SERVER_HOST_UNAVAILABLE";
pub const APP_SERVER_HELLO_REQUIRED: &str = "APP_SERVER_HELLO_REQUIRED";
pub const HOST_LOST_EVENT: &str = "app_server.host_lost";
pub const EXIT_OK: i32 = 0;
pub const EXIT_HELLO_REQUIRED: i32 = 2;
pub const EXIT_HOST_UNAVAILABLE: i32 = 3;
pub const EXIT_HOST_LOST: i32 = 4;
pub const EXIT_HANDSHAKE_REJECTED: i32 = 5;
pub const EXIT_NOT_PIPED: i32 = 6;
`;

const LIMITS_RS = `
pub const MAX_IMAGE_ATTACHMENTS_PER_TURN: usize = 10;
pub(crate) const MAX_IMAGE_ATTACHMENT_BYTES: u64 = 20_971_520; // 20 MiB
`;

const EXTRA_CODE = 'pub const X: &str = "APP_SERVER_NEW";\n';

function factsFor(source, overrides = {}) {
  return {
    methods: new Set(Object.keys(source.methods)),
    events: new Set(Object.keys(source.events)),
    frames: new Set(Object.keys(source.frames)),
    codes: new Set(source.codes),
    protocolVersion: source.since_protocol_version,
    capabilityDeclared: true,
    forwarderText: FORWARDER_RS,
    limitsText: LIMITS_RS,
    ...overrides,
  };
}

test("小校验器：类型、必填、枚举、数组、oneOf、$ref，以及不支持的关键字", () => {
  const list = { type: "array", items: { $ref: "#/$defs/Item" } };
  assert.deepEqual(validate(list, [{ id: "x", kind: "a", extra: 1 }], DEFS), []);
  assert.equal(validate(list, [{ kind: "c" }], DEFS).length, 2);
  assert.deepEqual(validate({ type: "number" }, 3, DEFS), []);
  assert.equal(validate({ type: ["string", "null"] }, 3, DEFS).length, 1);
  const either = { oneOf: [{ type: "string" }, { $ref: "#/$defs/Item" }] };
  assert.deepEqual(validate(either, "s", DEFS), []);
  assert.equal(validate(either, 1, DEFS).length, 1);
  assert.equal(validate({ type: "array", maxItems: 1 }, [1, 2], DEFS).length, 1);
  assert.deepEqual(unsupportedKeywords({ type: "object", minProperties: 1 }, DEFS), [
    "$.minProperties：不支持的关键字",
  ]);
  assert.equal(unsupportedKeywords({ $ref: "#/$defs/Nope" }, DEFS).length, 1);
});

test("真相源自检通过；坏例子、缺例子会被查出来", () => {
  const source = realSource();
  assert.deepEqual(checkSource(source), []);
  const broken = structuredClone(source);
  broken.methods["turn.abort"].examples[0].params = {};
  delete broken.frames.done.examples;
  broken.methods["turn.send"].params.properties.attachments.maxItems = 3;
  broken.limits.max_image_bytes.code = "TUI_BRIDGE_NOPE";
  const problems = checkSource(broken);
  const has = (...parts) => problems.some((line) => parts.every((part) => line.includes(part)));
  assert.ok(has("methods.turn.abort.params", "stream_id"));
  assert.ok(has("frames.done.data", "至少要一组例子"));
  assert.ok(has("limits.max_images_per_turn", "maxItems"));
  assert.ok(has("limits.max_image_bytes", "TUI_BRIDGE_NOPE"));
});

test("对代码核对：名字、版本、能力串、转发器常量", () => {
  const source = realSource();
  assert.deepEqual(checkAgainstCode(source, factsFor(source)), []);
  const { strings, ints } = forwarderConsts(FORWARDER_RS);
  assert.equal(strings.get("HOST_LOST_EVENT"), "app_server.host_lost");
  assert.equal(ints.get("EXIT_NOT_PIPED"), 6);
  assert.equal(numberConsts(LIMITS_RS).get("MAX_IMAGE_ATTACHMENT_BYTES"), 20971520);
  const bad = checkAgainstCode(
    source,
    factsFor(source, {
      methods: new Set(["hello"]),
      protocolVersion: "1.7.0",
      capabilityDeclared: false,
      forwarderText: `${FORWARDER_RS.replace("= 6;", "= 7;")}${EXTRA_CODE}`,
    }),
  );
  assert.ok(bad.some((line) => line.includes("方法 turn.send")));
  assert.ok(bad.some((line) => line.includes("1.7.0")));
  assert.ok(bad.some((line) => line.includes("app_shell.v1")));
  assert.ok(bad.some((line) => line.includes("EXIT_NOT_PIPED")));
  assert.ok(bad.some((line) => line.includes("APP_SERVER_NEW")));
  assert.ok(checkAgainstCode(source, factsFor(source, { protocolVersion: "2.0.0" })).length > 0);
  assert.ok(checkAgainstCode(source, factsFor(source, { forwarderText: null })).length > 0);
  const smaller = LIMITS_RS.replace("= 10;", "= 5;");
  const limitErrors = checkAgainstCode(source, factsFor(source, { limitsText: smaller }));
  assert.ok(limitErrors.some((line) => line.includes("MAX_IMAGE_ATTACHMENTS_PER_TURN")));
  assert.ok(checkAgainstCode(source, factsFor(source, { limitsText: null })).length > 0);
});

test("生成：schema 结构、字段简述，以及写入后 --check 认得出漂移", () => {
  const source = realSource();
  const schema = renderSchema(source);
  assert.equal(schema["x-protocol-version"], source.since_protocol_version);
  assert.equal(Object.keys(schema["x-methods"]).length, Object.keys(source.methods).length);
  assert.ok(schema.$defs["method.turn.send.params"].examples.length > 0);
  assert.ok(schema["x-events"]["app_server.host_lost"]);
  assert.equal(describeFields(DEFS.Item), "`id`、`kind?`");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "app-shell-"));
  try {
    for (const rel of [PATHS.source, PATHS.doc, PATHS.example]) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.copyFileSync(path.join(repo, rel), path.join(root, rel));
    }
    const quiet = { log: () => {}, error: () => {} };
    assert.equal(run({ root, ...quiet }), 0);
    const doc = fs.readFileSync(path.join(root, PATHS.doc), "utf8");
    assert.ok(doc.includes("| `turn.send` |"));
    assert.ok(fs.existsSync(path.join(root, PATHS.schema)));

    const errors = [];
    fs.writeFileSync(path.join(root, PATHS.schema), "{}\n", "utf8");
    assert.equal(run({ root, check: true, log: () => {}, error: (line) => errors.push(line) }), 1);
    assert.ok(errors.some((line) => line.includes(PATHS.schema)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
