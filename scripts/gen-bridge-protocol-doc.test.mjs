import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DOC_PATH,
  MIN_VERSION_LINE_PREFIX,
  SECTION_NAMES,
  SOURCE_PATHS,
  VERSION_LINE_PREFIX,
  applySections,
  beginMarker,
  collect,
  diffLines,
  endMarker,
  protocolExtraFiles,
  renderSections,
  run,
  rustConsts,
  rustModule,
  rustScalar,
  scalarValue,
} from "./gen-bridge-protocol-doc.mjs";

const PROTOCOL_RS = `
pub(super) const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;
pub(super) const PROTOCOL_VERSION: &str = "2.1.0";
pub(super) const MIN_CLIENT_PROTOCOL_VERSION: &str = "2.0.0";
pub(super) mod methods {
    /// 握手。
    pub const HELLO: &str = "hello";
    #[allow(dead_code)]
    /// 列对话；
    /// 第二行。
    pub const THREADS_LIST: &str = "threads.list";
    pub const NO_DOC: &str = "no.doc";
}
pub(super) mod events {
    /// 流 | 帧。
    pub const STREAM: &str = "stream";
}
pub(super) mod codes {
    /// token 不对。
    /// 处理：重读桥文件。
    pub const UNAUTHORIZED: &str = "TUI_BRIDGE_UNAUTHORIZED";
}
fn helper() { if true { let _ = "}"; } }
`;
const MOD_RS = "pub const BRIDGE_FILE_VERSION: u32 = 1;\n";
const CLIENT_RS = `
pub mod frames {
    /// 正文增量：\`content\`。
    pub const TOKEN: &str = "token";
}
`;
const EXAMPLE_PY = 'print("hi")\r\n\r\n';
const SOURCES = {
  protocol: PROTOCOL_RS,
  bridgeMod: MOD_RS,
  clientProtocol: CLIENT_RS,
  example: EXAMPLE_PY,
};

function docWithMarkers(filler = "旧内容") {
  const parts = SECTION_NAMES.map((name) => `${beginMarker(name)}\n${filler}\n${endMarker(name)}`);
  return `# 标题\n\n手写段落。\n\n${parts.join("\n\n手写。\n\n")}\n\n结尾手写。\n`;
}

function tempRoot(doc) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-doc-"));
  const files = {
    [SOURCE_PATHS.protocol]: PROTOCOL_RS,
    [SOURCE_PATHS.bridgeMod]: MOD_RS,
    [SOURCE_PATHS.clientProtocol]: CLIENT_RS,
    [SOURCE_PATHS.example]: EXAMPLE_PY,
  };
  if (doc !== null) files[DOC_PATH] = doc;
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text, "utf8");
  }
  return root;
}

const quiet = { log: () => {}, error: () => {} };

test("rustModule 取到花括号内文，找不到返回 null", () => {
  const body = rustModule(PROTOCOL_RS, "methods");
  assert.match(body, /THREADS_LIST/);
  assert.doesNotMatch(body, /STREAM/);
  assert.equal(rustModule(PROTOCOL_RS, "nothing"), null);
});

test("rustConsts 收集 /// 注释，跳过属性，没注释的常量 doc 为空", () => {
  const items = rustConsts(rustModule(PROTOCOL_RS, "methods"));
  assert.deepEqual(items, [
    { name: "HELLO", value: "hello", doc: ["握手。"] },
    { name: "THREADS_LIST", value: "threads.list", doc: ["列对话；", "第二行。"] },
    { name: "NO_DOC", value: "no.doc", doc: [] },
  ]);
});

test("rustScalar 与 scalarValue 读出字符串和乘法常量", () => {
  assert.equal(scalarValue(rustScalar(PROTOCOL_RS, "PROTOCOL_VERSION")), "2.1.0");
  assert.equal(scalarValue("4 * 1024 * 1024"), 4194304);
  assert.equal(scalarValue("1_000"), 1000);
  assert.equal(scalarValue("SOME_EXPR"), "SOME_EXPR");
  assert.equal(scalarValue(null), null);
  assert.equal(rustScalar(PROTOCOL_RS, "MISSING"), null);
});

test("collect 缺了模块就报出是哪个文件的哪个模块", () => {
  assert.throws(
    () => collect({ ...SOURCES, clientProtocol: "" }),
    /tui\/src\/protocol\.rs 的 mod frames/,
  );
  assert.throws(() => collect({ ...SOURCES, example: "\n" }), /bridge_minimal_client\.py/);
});

test("collect 把 protocol_mobile.rs 的方法与事件接在表尾，缺了就不接", () => {
  const mobile = `
pub(in crate::tui_bridge) mod methods {
    /// 中转开关。
    pub const MOBILE_RELAY_SET: &str = "mobile.relay.set";
}
pub(in crate::tui_bridge) mod events {
    /// 公钥待确认。
    pub const MOBILE_SAFETY_KEY_REQUEST: &str = "mobile_safety_key_request";
}
`;
  const file = "src-tauri/src/tui_bridge/protocol_mobile.rs";
  const model = collect({ ...SOURCES, protocolExtras: [{ file, source: mobile }] });
  assert.deepEqual(
    model.methods.map((m) => m.value),
    ["hello", "threads.list", "no.doc", "mobile.relay.set"],
  );
  assert.deepEqual(
    model.events.map((e) => e.value),
    ["stream", "mobile_safety_key_request"],
  );
  const sections = renderSections(model);
  assert.ok(sections["bridge-methods"].endsWith("| `mobile.relay.set` | 中转开关。 |"));
  assert.ok(sections["bridge-events"].endsWith("| `mobile_safety_key_request` | 公钥待确认。 |"));
  assert.deepEqual(
    collect(SOURCES).methods.map((m) => m.value),
    ["hello", "threads.list", "no.doc"],
  );
});

test("renderSections：版本行前缀固定，错误码按「处理：」拆成两栏，竖线转义", () => {
  const sections = renderSections(collect(SOURCES));
  assert.deepEqual(Object.keys(sections), SECTION_NAMES);
  assert.ok(sections["bridge-version"].includes(`${VERSION_LINE_PREFIX}\`2.1.0\``));
  assert.ok(sections["bridge-version"].includes(`${MIN_VERSION_LINE_PREFIX}\`2.0.0\``));
  assert.ok(sections["bridge-version"].includes("`4194304` 字节（4 MiB）"));
  assert.ok(
    sections["bridge-errors"].includes(
      "| `TUI_BRIDGE_UNAUTHORIZED` | token 不对。 | 重读桥文件。 |",
    ),
  );
  assert.ok(sections["bridge-events"].includes("流 \\| 帧。"));
  assert.ok(sections["bridge-methods"].includes("| `threads.list` | 列对话；第二行。 |"));
  assert.ok(sections["bridge-frames"].includes("| `token` | 正文增量：`content`。 |"));
  assert.ok(sections["bridge-example"].endsWith('```python\nprint("hi")\n```'));
});

test("applySections 只换标记之间的内容，报出缺的标记，保留 CRLF", () => {
  const sections = Object.fromEntries(SECTION_NAMES.map((name) => [name, `新-${name}`]));
  const { text, missing, current } = applySections(docWithMarkers(), sections);
  assert.deepEqual(missing, []);
  assert.equal(current["bridge-errors"], "旧内容");
  assert.ok(
    text.includes(
      `${beginMarker("bridge-errors")}\n新-bridge-errors\n${endMarker("bridge-errors")}`,
    ),
  );
  assert.ok(text.includes("手写段落。") && text.includes("结尾手写。"));

  const crlf = applySections(docWithMarkers().replace(/\n/g, "\r\n"), sections);
  assert.ok(crlf.text.includes("\r\n新-bridge-version\r\n"));

  const partial = applySections(
    `${beginMarker("bridge-version")}\nx\n${endMarker("bridge-version")}\n`,
    sections,
  );
  assert.deepEqual(
    partial.missing,
    SECTION_NAMES.filter((name) => name !== "bridge-version"),
  );
});

const EXTRA_RS = `
pub(super) mod methods {
    /// 管理面板。
    pub const MANAGE_LIST: &str = "manage.list";
}
pub(super) mod codes {
    /// 没确认。
    /// 处理：先确认。
    pub const CONFIRM: &str = "TUI_BRIDGE_X_CONFIRM";
}
`;

test("collect 把 protocol_<名>.rs 的同名模块接在后面，缺的、空的模块跳过", () => {
  const model = collect({
    ...SOURCES,
    protocolExtras: [
      { file: "a/protocol_empty.rs", source: "pub(super) mod events {}\n" },
      { file: "a/protocol_manage.rs", source: EXTRA_RS },
    ],
  });
  assert.deepEqual(
    model.methods.map((m) => m.value),
    ["hello", "threads.list", "no.doc", "manage.list"],
  );
  assert.deepEqual(
    model.events.map((e) => e.value),
    ["stream"],
  );
  assert.deepEqual(model.codes.at(-1), {
    name: "CONFIRM",
    value: "TUI_BRIDGE_X_CONFIRM",
    doc: ["没确认。", "处理：先确认。"],
  });
  const sections = renderSections(model);
  assert.ok(sections["bridge-methods"].includes("| `manage.list` | 管理面板。 |"));
  assert.ok(sections["bridge-methods"].includes("tui_bridge/protocol*.rs"));
});

test("collect：分文件不能顺带撑起 protocol.rs 里缺的模块，线上名重复报错", () => {
  const noEvents = PROTOCOL_RS.replace(/pub\(super\) mod events \{[^}]*\}/, "");
  const extras = [
    { file: "x", source: 'pub(super) mod events {\n    pub const E: &str = "e";\n}\n' },
  ];
  assert.throws(
    () => collect({ ...SOURCES, protocol: noEvents, protocolExtras: extras }),
    /protocol\.rs 的 mod events/,
  );
  const dup = 'pub(super) mod methods {\n    pub const AGAIN: &str = "hello";\n}\n';
  assert.throws(
    () => collect({ ...SOURCES, protocolExtras: [{ file: "a/protocol_dup.rs", source: dup }] }),
    /"hello".*protocol_dup\.rs/,
  );
});

test("protocolExtraFiles 按文件名排序，跳过 protocol.rs 和 *_tests.rs", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-doc-extra-"));
  const dir = path.join(root, SOURCE_PATHS.protocolDir);
  fs.mkdirSync(dir, { recursive: true });
  const names = [
    "protocol.rs",
    "protocol_tests.rs",
    "protocol_b.rs",
    "protocol_a.rs",
    "protocol_a_tests.rs",
    "other.rs",
  ];
  for (const name of names) fs.writeFileSync(path.join(dir, name), "", "utf8");
  assert.deepEqual(protocolExtraFiles(root), [
    `${SOURCE_PATHS.protocolDir}/protocol_a.rs`,
    `${SOURCE_PATHS.protocolDir}/protocol_b.rs`,
  ]);
  fs.rmSync(root, { recursive: true, force: true });
  assert.deepEqual(protocolExtraFiles(root), []);
});

test("diffLines 列出只在一边出现的行", () => {
  assert.deepEqual(diffLines("a\nb", "a\nc"), ["- b", "+ c"]);
  assert.equal(diffLines("a\nb", "b\na").length, 1);
});

test("run：文档过期时 --check 失败，生成后再核对通过，标记外内容不动", () => {
  const root = tempRoot(docWithMarkers());
  const errors = [];
  assert.equal(run({ root, check: true, log: () => {}, error: (line) => errors.push(line) }), 1);
  assert.ok(errors.some((line) => line.includes("bridge-version")));
  assert.equal(run({ root, check: false, ...quiet }), 0);
  assert.equal(run({ root, check: true, ...quiet }), 0);
  const doc = fs.readFileSync(path.join(root, DOC_PATH), "utf8");
  assert.ok(doc.includes("手写段落。") && doc.includes(`${VERSION_LINE_PREFIX}\`2.1.0\``));
  fs.rmSync(root, { recursive: true, force: true });
});

test("run：缺文档或缺标记时失败", () => {
  const noDoc = tempRoot(null);
  assert.equal(run({ root: noDoc, check: true, ...quiet }), 1);
  fs.rmSync(noDoc, { recursive: true, force: true });
  const noMarkers = tempRoot("# 只有标题\n");
  assert.equal(run({ root: noMarkers, check: false, ...quiet }), 1);
  fs.rmSync(noMarkers, { recursive: true, force: true });
});

test("仓库里的 docs/桥协议.md 与代码一致", () => {
  const errors = [];
  const code = run({ check: true, log: () => {}, error: (line) => errors.push(line) });
  assert.equal(code, 0, errors.join("\n"));
});
