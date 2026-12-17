import assert from "node:assert/strict";
import { test } from "node:test";

import { forbiddenFileRule, scanText } from "./me-secret-scan.mjs";

// 样本在运行时拼出来，免得本文件自己被导出树扫描命中。
const j = (...parts) => parts.join("");
const B64 = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKjMzEfYyjiWA4R4";
const rules = (rel, text) => scanText(rel, text, []).map((h) => h.rule);

test("像真值的密钥都会命中", () => {
  assert.deepEqual(rules("a.ts", j("-----BEGIN ", "PRIVATE KEY-----\n", B64)), ["private-key"]);
  assert.deepEqual(rules("a.ts", j('k = "sk-', "proj-Q9w8E7r6T5y4U3i2O1p0Lk9Jh8Gf7Ds6", '"')), [
    "openai-like-sk",
  ]);
  assert.deepEqual(rules("a.ts", j("gh", "p_", "Q9w8E7r6T5y4U3i2O1p0Lk9Jh8Gf7Ds6Aa1Bb")), [
    "github-token",
  ]);
  assert.deepEqual(rules("a.ts", j("AK", "IAQ9W8E7R6T5Y4U3I2")), ["aws-key-id"]);
  assert.deepEqual(rules("a.ts", j("LT", "AI5tQ9w8E7r6T5y4U3")), ["aliyun-key-id"]);
  assert.deepEqual(rules("a.py", j('password = "', "Hz7kQ2", "vLp9", '"')), ["credential-literal"]);
  assert.deepEqual(rules("a.rs", j('let u = "http://', "10.20.3.4", ':8001";')), ["private-ip"]);
});

test("占位、造假值、测试里的地址不算", () => {
  assert.deepEqual(rules("a.ts", j("-----BEGIN ", "RSA PRIVATE KEY-----\\nabc")), []);
  assert.deepEqual(rules("a.ts", j("AK", "IAIOSFODNN7EXAMPLE")), []);
  assert.deepEqual(rules("a.json", j('"password": "', "Passwort", '"')), []);
  assert.deepEqual(rules("a.py", j('token = "${', 'API_TOKEN}"')), []);
  assert.deepEqual(rules("x/tests.rs", j('"', "10.0.0.8", '"')), []);
  assert.deepEqual(
    rules("a.rs", j('fn f() {}\n#[cfg(test)]\nmod t { const H: &str = "', "192.168.1.9", '"; }')),
    [],
  );
  assert.deepEqual(rules("a.rs", j('"', "192.0.2.10", '"')), []);
});

test("文件名层面的禁带文件", () => {
  assert.equal(forbiddenFileRule("python/.env"), "env-file");
  assert.equal(forbiddenFileRule("python/.env.local"), "env-file");
  assert.equal(forbiddenFileRule("python/.env.example"), null);
  assert.equal(forbiddenFileRule("src-tauri/capabilities/dev.json"), "dev-json");
  assert.equal(forbiddenFileRule("keys/updater.key"), "key-file");
  assert.equal(forbiddenFileRule("a/id_ed25519"), "ssh-key-file");
  assert.equal(forbiddenFileRule("a/id_ed25519.pub"), null);
});
