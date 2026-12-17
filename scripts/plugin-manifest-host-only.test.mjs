import assert from "node:assert/strict";
import test from "node:test";

import { validateHostOnlyMethods } from "./plugin-manifest-host-only.mjs";
import { manifestSigningPayload } from "./plugin-manifest-signing-payload.mjs";

/** 与 Rust `tests_host_only.rs::CANONICAL_WORKER_WITH_HOST_ONLY` 逐字节相同。 */
const CANONICAL_WORKER_WITH_HOST_ONLY =
  '{"activation":"on_demand","entrypoint":"payload/worker/main.py",' +
  '"execution_policy":"sandbox","host_only_methods":["control.turn_end","control.resume"],' +
  '"id":"main","isolation":"sandboxed_plugin","protocol_version":"2.0",' +
  '"resource_limits":{"cpu_percent":25,"max_inflight":8,"memory_mb":512}}';

function manifestWith(hostOnly) {
  const worker = {
    id: "main",
    entrypoint: "payload/worker/main.py",
    protocol_version: "2.0",
    isolation: "sandboxed_plugin",
    activation: "on_demand",
    resource_limits: { memory_mb: 512, cpu_percent: 25, max_inflight: 8 },
  };
  if (hostOnly !== undefined) worker.host_only_methods = hostOnly;
  return {
    schema_version: 3,
    plugin_id: "example.worker",
    name: "Worker Example",
    version: "2.0.0",
    contributions: { resources: [] },
    workers: [worker],
    files: {},
  };
}

test("host_only_methods 缺省与空数组签名字节相同", () => {
  const absent = manifestSigningPayload(manifestWith(undefined));
  assert.equal(absent.includes(Buffer.from("host_only_methods")), false);
  assert.deepEqual(manifestSigningPayload(manifestWith([])), absent);
});

test("非空 host_only_methods 进签名字节，且与 Rust 规范化一致", () => {
  const payload = manifestSigningPayload(manifestWith(["control.turn_end", "control.resume"]));
  assert.ok(payload.includes(Buffer.from(CANONICAL_WORKER_WITH_HOST_ONLY)));
  assert.notDeepEqual(payload, manifestSigningPayload(manifestWith(undefined)));
});

test("打包校验：格式、去重、上限与 trigger / event_channel 指向", () => {
  const collect = (manifest) => {
    const errors = [];
    validateHostOnlyMethods(manifest, (code) => errors.push(code));
    return errors;
  };
  assert.deepEqual(collect(manifestWith(["control.turn_end"])), []);
  for (const bad of [[""], ["a b"], ["a".repeat(129)], ["x", "x"]]) {
    assert.deepEqual(collect(manifestWith(bad)), ["PLUGIN_WORKER_INVALID"], JSON.stringify(bad));
  }
  const overflow = Array.from({ length: 17 }, (_, index) => `control.m${index}`);
  assert.deepEqual(collect(manifestWith(overflow)), ["PLUGIN_WORKER_INVALID"]);
  const withTrigger = {
    ...manifestWith(["control.turn_end"]),
    triggers: [{ id: "t", worker: "main", operation: "control.turn_end" }],
    event_channels: [{ id: "e", worker: "main", operation: "control.turn_end" }],
  };
  assert.deepEqual(collect(withTrigger), [
    "PLUGIN_TRIGGER_INVALID",
    "PLUGIN_EVENT_CHANNEL_INVALID",
  ]);
});
