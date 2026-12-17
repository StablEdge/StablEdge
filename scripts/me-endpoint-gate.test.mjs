import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { endpointHits, scanEndpoints } from "./me-endpoint-gate.mjs";

const cfg = {
  ownDomains: ["stabledge.com", "stabledge.cn"],
  reservedSuffixes: [".example", ".invalid"],
  hosts: [
    { host: "github.com", privacy: true, required: true },
    { host: "stabledge.com" },
    { host: "dl.stabledge.com", testOnly: true },
  ],
  blockedPaths: [{ re: "stabledge\\.com(?::\\d+)?/api/" }],
};
const rules = (rel, text) => scanEndpoints(rel, text, cfg).hits.map((h) => `${h.rule}:${h.host}`);

test("自家域名不在白名单、团队接口路径、测试专用主机出现在源码里都拦", () => {
  // 拼出来，免得本文件进导出树后自己命中。
  assert.deepEqual(rules("a.ts", `"https://ub.${"stabledge.com"}/x"`), [
    "own-host-not-allowed:ub.stabledge.com",
  ]);
  // 样例和期望值都拼出来：期望值里的路径照样会被门禁扫到。
  const teamPath = `stabledge.com/${"api"}/`;
  const teamApi = `"https://${teamPath}v1/desktop"`;
  assert.deepEqual(rules("a.ts", teamApi), [`blocked-path:${teamPath}`]);
  // 团队版接口路径测试里也拦。
  assert.deepEqual(rules("a.test.ts", teamApi), [`blocked-path:${teamPath}`]);
  assert.deepEqual(rules("a.ts", '"https://dl.stabledge.com/latest.json"'), [
    "test-only-host:dl.stabledge.com",
  ]);
});

test("白名单主机、保留后缀、测试里的反例放行", () => {
  assert.deepEqual(
    rules("a.ts", '"https://stabledge.com/download" "https://x.stabledge.cn.example/"'),
    [],
  );
  assert.deepEqual(rules("a.test.ts", '"https://dl.stabledge.com/latest.json"'), []);
  assert.deepEqual(rules("a.ts", '"https://api.openai.com/v1"'), []);
});

test("必要地址被剥掉、PRIVACY 表与白名单不一致都报", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "me-endpoint-"));
  try {
    fs.writeFileSync(path.join(dir, "a.ts"), '"https://stabledge.com/download"');
    fs.writeFileSync(path.join(dir, "PRIVACY.md"), "| `docs.qq.com` | x |\n| `github.com` | y |\n");
    const got = endpointHits(dir, ["a.ts", "PRIVACY.md"], cfg).map((h) => `${h.rule}:${h.host}`);
    assert.deepEqual(got.sort(), [
      "privacy-host-not-in-allowlist:docs.qq.com",
      "required-host-missing:github.com",
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
