import assert from "node:assert/strict";
import test from "node:test";

import {
  FORBIDDEN_KEYS,
  findXFieldLiterals,
  isExemptPath,
} from "./check-channel-xfield-literals.mjs";

const hits = (source) => findXFieldLiterals(source).map((hit) => `${hit.line}:${hit.key}`);

test("bare x-field keys in runtime code are reported", () => {
  assert.deepEqual(hits('const MESSAGE_MENTIONED_FIELD: &str = "mentioned";'), ["1:mentioned"]);
  assert.deepEqual(hits('let b = event.message.get("backfill");'), ["1:backfill"]);
  assert.deepEqual(hits('ms_of(item, "create_time")'), ["1:create_time"]);
  assert.deepEqual(hits('m.insert("dedupe_key".into(), v); m.get("reply_in_thread");'), [
    "1:dedupe_key",
    "1:reply_in_thread",
  ]);
  assert.deepEqual(hits('let t = msg["create_time_ms"];'), ["1:create_time_ms"]);
});

test("every forbidden key is caught", () => {
  for (const key of FORBIDDEN_KEYS) {
    assert.deepEqual(hits(`let v = obj.get("${key}");`), [`1:${key}`]);
  }
});

test("identifiers, longer strings, comments and accessors are fine", () => {
  assert.deepEqual(hits("let mentioned = event.message_mentioned();"), []);
  assert.deepEqual(hits('tracing::debug!("backfill result received (unhandled)");'), []);
  assert.deepEqual(hits("let key = generated_inbound::MESSAGE_MENTIONED_FIELD;"), []);
  assert.deepEqual(hits('// legacy: "mentioned" used to be read here'), []);
  assert.deepEqual(hits('ms_of(item, "update_time")'), []);
});

test("cfg(test) blocks are exempt, code after them is not", () => {
  const source = [
    "#[cfg(test)]",
    "mod tests {",
    "    fn a() {",
    '        chatter.message["mentioned"] = json!(false);',
    "    }",
    "}",
    'const LATE: &str = "backfill";',
  ].join("\n");
  assert.deepEqual(hits(source), ["7:backfill"]);
  const single = ["#[cfg(test)]", "use helper::mentioned;", 'let k = "mentioned";'].join("\n");
  assert.deepEqual(hits(single), ["3:mentioned"]);
});

test("generated files and test files are exempt by path", () => {
  assert.equal(isExemptPath("src-tauri/src/channel/generated_inbound.rs"), true);
  assert.equal(isExemptPath("src-tauri/src/channel/runner_tests.rs"), true);
  assert.equal(isExemptPath("src-tauri/src/channel/tests/inbound.rs"), true);
  assert.equal(isExemptPath("src-tauri/src/channel/tests.rs"), true);
  assert.equal(isExemptPath("src-tauri/src/channel/intake_hook.rs"), false);
  assert.equal(isExemptPath("src-tauri/src/issues/intake/channel_hook.rs"), false);
});
