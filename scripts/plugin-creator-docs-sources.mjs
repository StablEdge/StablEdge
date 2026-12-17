// 插件开发手册一致性检查的真源读取与解析。只读：两个协议注册表、SDK 类型、manifest schema、
// 权限白名单、错误码登记册与 Rust 错误码常量。解析函数都只吃字符串，便于测试注入假输入。
import fs from "node:fs";
import path from "node:path";

export const SOURCE_PATHS = Object.freeze({
  bridgeRegistry: "plugin/protocol/v2/workspace-bridge.registry.json",
  workerRegistry: "plugin/protocol/worker-v2/registry.json",
  workspaceSdk: "plugin/sdk/workspace.ts",
  workerSdk: "plugin/sdk/worker/index.ts",
  manifestSchema: "plugin/protocol/v3/manifest.schema.json",
  permissionValidator: "src-tauri/src/plugin/manifest/permission_allowlist.rs",
  permissionConstants: "src-tauri/src/plugin/registry_permissions.rs",
  errorCodesDoc: "docs/error-codes.md",
});

/** 错误码常量真源（R3 一级真源）。`generated_protocol.rs` 是插件安装/网络错误的生成物。 */
export const RUST_CODE_FILES = Object.freeze([
  "src-tauri/src/plugin_worker/codes.rs",
  "src-tauri/src/global_worker/codes.rs",
  "src-tauri/src/plugin/generated_workspace_protocol.rs",
  "src-tauri/src/plugin/generated_worker_protocol.rs",
  "src-tauri/src/plugin/generated_protocol.rs",
]);
/** R3 二级真源：宿主实现里的字符串字面量；只命中这里的码不报错，但会提示未登记。 */
export const RUST_IMPL_ROOT = "src-tauri/src";
export const SDK_ROOT_INTERFACE = "StablEdgePluginApi";
export const WORKER_CONTEXT_INTERFACE = "WorkerOperationContext";
export const BROWSER_GLOBAL_INTERFACE = "Window";
const WORKER_HOST_METHOD_TYPE = /export\s+type\s+WorkerHostMethod\s*=([^;]+);/;
const WORKER_TO_HOST = "worker_to_host";
const MAX_TYPE_DEPTH = 6;

const PLUGIN_CODE_LITERAL = /"(PLUGIN_[A-Z0-9_]*[A-Z0-9])\b/g;
const PLUGIN_CODE_TOKEN = /(?<![A-Za-z0-9_])PLUGIN_[A-Z0-9_]+/g;
const PERMISSION_LITERAL = /"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g;
const RUST_TEST_FILE = /(^|[\\/_])tests?(\.rs$|[\\/])/;
const CFG_TEST = /^\s*#\[cfg\(test\)\]/m;

// ---------- 注册表 ----------

export function bridgeErrorCodes(bridge) {
  return [...bridge.errors];
}

export function workerErrorNames(worker) {
  return worker.errors.map((entry) => entry.name);
}

export function workerToHostMethods(worker) {
  return worker.methods.filter((m) => m.direction === WORKER_TO_HOST).map((m) => m.name);
}

export function workerHostMethodUnion(workerSdkText) {
  const match = workerSdkText.match(WORKER_HOST_METHOD_TYPE);
  if (!match) return [];
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

// ---------- 错误码 ----------

/** 登记册里的 `PLUGIN_X_` 前缀写法（`PLUGIN_WINDOW_*`）不是码，丢掉。 */
export function docErrorCodes(markdown) {
  return [...new Set([...markdown.matchAll(PLUGIN_CODE_TOKEN)].map((m) => m[0]))].filter(
    (code) => !code.endsWith("_"),
  );
}

export function rustErrorCodes(rustText) {
  return [...new Set([...rustText.matchAll(PLUGIN_CODE_LITERAL)].map((m) => m[1]))];
}

/** 去掉 `#[cfg(test)]` 之后的内容：测试模块按惯例放在文件末尾。 */
export function stripRustTests(rustText) {
  const index = rustText.search(CFG_TEST);
  return index < 0 ? rustText : rustText.slice(0, index);
}

function walkRust(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "tests") walkRust(full, out);
    } else if (entry.name.endsWith(".rs") && !RUST_TEST_FILE.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

// ---------- 权限 ----------

export function schemaPermissions(schema) {
  return [...schema.$defs.requestedPermission.properties.permission.enum];
}

/**
 * `permission_allowlist.rs` 的 `fn allowed_permission` 函数体里的字面量 + `registry_permissions.rs` 的
 * 权限常量（窗口、编辑器、Q459 的 `agent.lite` / `account.*`）。函数体取到第一个顶格的 `}` 为止，
 * 不读文件末尾测试模块里的字面量。
 */
export function rustPermissions(validatorText, constantsText) {
  const block = validatorText.match(/fn allowed_permission[\s\S]*?\n\}/);
  const literals = block ? [...block[0].matchAll(PERMISSION_LITERAL)].map((m) => m[1]) : [];
  const constants = [
    ...constantsText.matchAll(/pub\(crate\) const PERMISSION_[A-Z0-9_]+: &str = "([^"]+)";/g),
  ].map((m) => m[1]);
  return [...new Set([...literals, ...constants])];
}

// ---------- TypeScript 接口展开 ----------

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'])\/\/[^\n]*/g, "$1 ");
}

function blockEnd(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** `interface 名 {...}` → 名 → 体（去注释）。`extends` 不展开，见报告盲区。 */
export function interfaceBodies(source) {
  const text = stripComments(source);
  const bodies = new Map();
  for (const match of text.matchAll(/interface\s+(\w+)(?:\s+extends\s+[^{]+)?\s*\{/g)) {
    const open = match.index + match[0].length - 1;
    const close = blockEnd(text, open);
    if (close > open) bodies.set(match[1], text.slice(open + 1, close));
  }
  return bodies;
}

/** 按顶层 `;` 切成员；`()`、`{}`、`[]` 内的分号不切。 */
function splitMembers(body) {
  const members = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if ("({[".includes(ch)) depth += 1;
    else if (")}]".includes(ch)) depth -= 1;
    else if (ch === ";" && depth === 0) {
      members.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail) members.push(tail);
  return members.filter(Boolean);
}

const METHOD_MEMBER = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*(?:<[^(]*?>)?\s*\(/;
const INLINE_OBJECT_MEMBER = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*:\s*\{/;
const TYPE_REF_MEMBER = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*:\s*([A-Z][\w$]*)\s*$/;
const PROPERTY_MEMBER = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*:/;

function expandBody(body, prefix, bodies, depth, out) {
  if (depth > MAX_TYPE_DEPTH) return out;
  for (const member of splitMembers(body)) {
    let match = member.match(METHOD_MEMBER);
    if (match) {
      out.set(prefix + match[1], "method");
      continue;
    }
    match = member.match(INLINE_OBJECT_MEMBER);
    if (match) {
      const open = member.indexOf("{");
      const inner = member.slice(open + 1, blockEnd(member, open));
      out.set(prefix + match[1], "object");
      expandBody(inner, `${prefix}${match[1]}.`, bodies, depth + 1, out);
      continue;
    }
    match = member.match(TYPE_REF_MEMBER);
    if (match && bodies.has(match[2])) {
      out.set(prefix + match[1], "object");
      expandBody(bodies.get(match[2]), `${prefix}${match[1]}.`, bodies, depth + 1, out);
      continue;
    }
    match = member.match(PROPERTY_MEMBER);
    if (match) out.set(prefix + match[1], "property");
  }
  return out;
}

/**
 * 从根接口逐层展开 SDK 成员：方法签名记为 method；内联对象和引用到同文件 interface 的成员
 * 记为 object 并继续展开；其余记为 property。返回 `Map<点分路径, kind>`。
 */
export function sdkMembers(source, rootInterface = SDK_ROOT_INTERFACE) {
  const bodies = interfaceBodies(source);
  const root = bodies.get(rootInterface);
  if (!root) return new Map();
  return expandBody(root, "", bodies, 0, new Map());
}

/** 单个 interface 的直接成员名（不展开）。 */
export function interfaceMemberNames(source, name) {
  const body = interfaceBodies(source).get(name);
  if (!body) return [];
  return [...expandBody(body, "", new Map(), MAX_TYPE_DEPTH, new Map()).keys()];
}

// ---------- 汇总 ----------

function read(root, relative) {
  return fs.readFileSync(path.join(root, relative), "utf8");
}

export function loadSources(root) {
  const bridge = JSON.parse(read(root, SOURCE_PATHS.bridgeRegistry));
  const worker = JSON.parse(read(root, SOURCE_PATHS.workerRegistry));
  const workspaceSdk = read(root, SOURCE_PATHS.workspaceSdk);
  const workerSdk = read(root, SOURCE_PATHS.workerSdk);
  const schema = JSON.parse(read(root, SOURCE_PATHS.manifestSchema));
  const errorDoc = read(root, SOURCE_PATHS.errorCodesDoc);
  const rustCodes = RUST_CODE_FILES.flatMap((file) => rustErrorCodes(read(root, file)));
  const implCodes = walkRust(path.join(root, RUST_IMPL_ROOT), []).flatMap((file) =>
    rustErrorCodes(stripRustTests(fs.readFileSync(file, "utf8"))),
  );
  return {
    bridgeErrors: bridgeErrorCodes(bridge),
    bridgeMethods: [...bridge.methods],
    bridgeEvents: [...bridge.events],
    workerErrors: workerErrorNames(worker),
    workerMethods: worker.methods.map((m) => m.name),
    workerToHost: workerToHostMethods(worker),
    workerHostUnion: workerHostMethodUnion(workerSdk),
    registeredCodes: [
      ...new Set([...bridgeErrorCodes(bridge), ...docErrorCodes(errorDoc), ...rustCodes]),
    ],
    implementationCodes: [...new Set(implCodes)],
    sdk: sdkMembers(workspaceSdk),
    workerContextMembers: interfaceMemberNames(workerSdk, WORKER_CONTEXT_INTERFACE),
    browserGlobalMembers: interfaceMemberNames(workspaceSdk, BROWSER_GLOBAL_INTERFACE),
    permissions: schemaPermissions(schema),
    rustPermissions: rustPermissions(
      read(root, SOURCE_PATHS.permissionValidator),
      read(root, SOURCE_PATHS.permissionConstants),
    ),
  };
}
