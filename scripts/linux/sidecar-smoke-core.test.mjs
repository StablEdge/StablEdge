import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  CODE_COMPONENT_START_TIMEOUT,
  FIELD,
  FrameReader,
  Handshake,
  KIND,
  ME_CORE_COMPONENT,
  METHOD_COMPONENT_READY,
  PIPE,
  SIDECAR_ENV,
  SIDECAR_FLAVOR,
  expectedComponents,
  smokeEnv,
} from "./sidecar-smoke-core.mjs";

const REPO_ROOT_URL = new URL("../../", import.meta.url);
const read = (relative) => readFileSync(new URL(relative, REPO_ROOT_URL), "utf8");
const GENERATED = read("python/app/ipc/generated_constants.py");
const generated = (name) => {
  const match = GENERATED.match(new RegExp(`^SIDECAR_PIPE_${name}: Final\\[\\w+\\] = (.+)$`, "m"));
  assert.ok(match, `generated_constants.py 里没有 SIDECAR_PIPE_${name}`);
  return JSON.parse(match[1]);
};

/** JSON 帧：长度头 + 类型 + 载荷。 */
function frame(msg, type = PIPE.TYPE_JSON) {
  const body = Buffer.from(typeof msg === "string" ? msg : JSON.stringify(msg));
  const head = Buffer.alloc(PIPE.HEAD_BYTES);
  head.writeUInt32BE(body.length, 0);
  head.writeUInt8(type, 4);
  return Buffer.concat([head, body]);
}

const HELLO = { kind: "hello", protocol_version: 1, pid: 42, sidecar_version: "", features: [] };
const ok = (extra = {}) => ({ ok: true, ...extra });
const failed = (code, message = "") => ({ ok: false, code, message });
const late = (name, report) => ({
  kind: "note",
  method: "component.ready",
  params: { name, report },
});

function feed(flavor, ...msgs) {
  const handshake = new Handshake(flavor);
  for (const msg of msgs) handshake.onFrame(msg);
  return handshake;
}

test("协议的名字和值和宿主生成的那份一致", () => {
  assert.equal(PIPE.TYPE_JSON, generated("FRAME_TYPE_JSON"));
  assert.equal(PIPE.TYPE_BINARY, generated("FRAME_TYPE_BINARY"));
  assert.equal(PIPE.MAX_PAYLOAD_BYTES, generated("MAX_PAYLOAD_BYTES"));
  assert.equal(PIPE.PROTOCOL_VERSION, generated("PROTOCOL_VERSION"));
  for (const [key, value] of Object.entries(FIELD)) assert.equal(value, generated(`FIELD_${key}`));
  for (const [key, value] of Object.entries(KIND)) assert.equal(value, generated(`KIND_${key}`));
  assert.equal(METHOD_COMPONENT_READY, generated("METHOD_COMPONENT_READY"));
  assert.equal(CODE_COMPONENT_START_TIMEOUT, generated("ERROR_COMPONENT_START_TIMEOUT"));
  assert.equal(SIDECAR_ENV.ME_CORE_DIR, generated("ENV_ME_CORE_DIR"));
});

test("环境变量名、形态名、组件名和宿主、辅助程序源码里的一致", () => {
  assert.ok(
    read("src-tauri/src/sidecar/launch_env.rs").includes(
      `const ENV_LOG_DIR: &str = "${SIDECAR_ENV.LOG_DIR}";`,
    ),
  );
  assert.ok(read("python/app/flavor.py").includes(`FLAVOR_ENV = "${SIDECAR_ENV.FLAVOR}"`));
  const tmp = read("python/connector_app/onefile_tmpdir.py");
  assert.ok(tmp.includes(`ENV_TMPDIR_RESTORE = "${SIDECAR_ENV.TMPDIR_RESTORE}"`));
  assert.ok(tmp.includes('RESTORE_SET_PREFIX = "set:"'));
  const flavors = read("src-tauri/src/flavor.rs");
  for (const name of Object.values(SIDECAR_FLAVOR)) {
    assert.ok(flavors.includes(`pub const FLAVOR_NAME: &str = "${name}";`), name);
  }
  assert.ok(read("python/app/flavor.py").includes(`FLAVOR_ME = "${SIDECAR_FLAVOR.ME}"`));
  const boot = read("python/app/llm/core/mh_boot.py");
  assert.ok(boot.includes(`COMPONENT_NAME: Final = "${ME_CORE_COMPONENT}"`));
});

test("帧：拆在几块里送来的照样拼得出，二进制帧只报长度", () => {
  const bytes = Buffer.concat([
    frame(HELLO),
    frame("abc", PIPE.TYPE_BINARY),
    frame({ kind: "ready" }),
  ]);
  const reader = new FrameReader();
  const got = [];
  for (let i = 0; i < bytes.length; i += 3) got.push(...reader.push(bytes.subarray(i, i + 3)));
  assert.deepEqual(got, [HELLO, { binary: 3 }, { kind: "ready" }]);
  assert.equal(reader.partial, false);
  reader.push(frame(HELLO).subarray(0, 7));
  assert.equal(reader.partial, true);
});

test("帧：类型不认识、超长、不是带 kind 的对象都报错", () => {
  assert.throws(() => new FrameReader().push(frame(HELLO, 9)), /不认识的帧类型 9/);
  const huge = Buffer.alloc(PIPE.HEAD_BYTES);
  huge.writeUInt32BE(PIPE.MAX_PAYLOAD_BYTES + 1, 0);
  huge.writeUInt8(PIPE.TYPE_JSON, 4);
  assert.throws(() => new FrameReader().push(huge), /超过上限/);
  assert.throws(() => new FrameReader().push(frame("[1]")), /带 kind 的对象/);
  assert.throws(() => new FrameReader().push(frame("{")), /读不懂/);
});

test("握手：官方版 hello 加 ready 就过，组件可以没有", () => {
  const done = feed(SIDECAR_FLAVOR.RELEASE, HELLO, { kind: "ready", components: {} });
  assert.equal(done.error, null);
  assert.equal(done.done, true);
  assert.deepEqual(done.components, []);
});

test("握手：第一帧不是 hello、协议版本不对就不过", () => {
  assert.match(feed(SIDECAR_FLAVOR.RELEASE, { kind: "ready" }).error, /第一帧应为 hello/);
  const v2 = feed(SIDECAR_FLAVOR.RELEASE, { ...HELLO, protocol_version: 2 });
  assert.match(v2.error, /协议版本是 2/);
});

test("握手：hello 和 ready 中间的别的帧不管", () => {
  const msgs = [HELLO, { kind: "req", id: 1 }, { kind: "note", method: "x" }, { binary: 3 }];
  const waiting = feed(SIDECAR_FLAVOR.RELEASE, ...msgs);
  assert.equal(waiting.stage, KIND.READY);
  assert.equal(waiting.done, false);
  assert.equal(waiting.error, null);
});

test("握手：Me 的 ready 里要有内核组件，而且要报 ok", () => {
  assert.deepEqual(expectedComponents(SIDECAR_FLAVOR.ME), [ME_CORE_COMPONENT]);
  const none = feed(SIDECAR_FLAVOR.ME, HELLO, { kind: "ready", components: {} });
  assert.match(none.error, /ready 里没有组件 me_core/);
  const bad = { me_core: failed("ME_CORE_DIR_MISSING", "no dir") };
  const down = feed(SIDECAR_FLAVOR.ME, HELLO, { kind: "ready", components: bad });
  assert.equal(down.error, "组件没起来：me_core 失败 ME_CORE_DIR_MISSING：no dir");
  const up = feed(SIDECAR_FLAVOR.ME, HELLO, {
    kind: "ready",
    components: { me_core: ok({ version: "0.1.0" }) },
  });
  assert.equal(up.done, true);
  assert.deepEqual(up.components, ["me_core ok（version=0.1.0）"]);
});

test("握手：5 秒内没起完的组件等它补报，补报 ok 才过", () => {
  const slow = { me_core: failed(CODE_COMPONENT_START_TIMEOUT, "still starting") };
  const ready = { kind: "ready", components: slow };
  const waiting = feed(SIDECAR_FLAVOR.ME, HELLO, ready);
  assert.equal(waiting.done, false);
  assert.equal(waiting.stage, KIND.NOTE);
  assert.deepEqual(waiting.waiting, [ME_CORE_COMPONENT]);
  const done = feed(SIDECAR_FLAVOR.ME, HELLO, ready, late("other", ok()), late("me_core", ok()));
  assert.equal(done.done, true);
  assert.deepEqual(done.components, ["me_core ok（补报）"]);
  const down = feed(SIDECAR_FLAVOR.ME, HELLO, ready, late("me_core", failed("CORE_X")));
  assert.match(down.error, /me_core 失败 CORE_X/);
});

test("不认识的形态报错", () => {
  assert.throws(() => expectedComponents("team"), /不认识的辅助程序形态 team/);
});

test("环境：从零拼，全在临时目录下；只有 Me 给内核目录", () => {
  const root = path.resolve("/tmp/smoke");
  const me = smokeEnv({ root, flavor: SIDECAR_FLAVOR.ME, basePath: "/usr/bin" });
  assert.equal(me.env[SIDECAR_ENV.FLAVOR], "me");
  assert.equal(me.env[SIDECAR_ENV.ME_CORE_DIR], path.join(root, "me-core"));
  assert.equal(me.env[SIDECAR_ENV.TMPDIR_RESTORE], `set:${path.join(root, "tmp")}`);
  assert.equal(me.env.PATH, "/usr/bin");
  for (const [key, value] of Object.entries(me.env)) {
    if (key === "PATH" || key === "LANG" || key === SIDECAR_ENV.FLAVOR) continue;
    assert.ok(value.replace(/^set:/, "").startsWith(root), `${key}=${value}`);
  }
  assert.ok(me.dirs.includes(path.join(root, "me-core")));
  const release = smokeEnv({ root, flavor: SIDECAR_FLAVOR.RELEASE, basePath: "/usr/bin" });
  assert.equal(release.env[SIDECAR_ENV.FLAVOR], "release");
  assert.equal(SIDECAR_ENV.ME_CORE_DIR in release.env, false);
  assert.equal(release.dirs.includes(path.join(root, "me-core")), false);
  assert.ok(
    !Object.keys(release.env).some((key) => key.startsWith("PYTHON") || key.startsWith("PIP")),
  );
});
