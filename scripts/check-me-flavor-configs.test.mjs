import assert from "node:assert/strict";
import test from "node:test";

import {
  ME_CONF,
  ME_UPDATER_ENDPOINTS,
  meUpdaterFailures,
  readJson,
} from "./check-me-flavor-configs.mjs";

const pubkey = (text) => Buffer.from(text).toString("base64");
const KEY = pubkey("untrusted comment: minisign public key: 0000000000000001\nRWQ...\n");

const ENDPOINTS = ME_UPDATER_ENDPOINTS;
const [GITHUB, MIRROR] = ENDPOINTS;

test("Me 的更新清单：先 GitHub，再 stabledge.cn（Q-611）", () => {
  assert.equal(MIRROR, "https://stabledge.cn/me/latest.json");
  assert.equal(
    GITHUB,
    "https://github.com/stabledge/stabledge/releases/latest/download/latest.json",
  );
  // 顺序反了也不行
  assert.equal(meUpdaterFailures({ pubkey: KEY, endpoints: [MIRROR, GITHUB] }).length, 1);
  assert.equal(meUpdaterFailures({ pubkey: KEY, endpoints: [GITHUB] }).length, 1);
  assert.equal(meUpdaterFailures({ pubkey: KEY, endpoints: [MIRROR] }).length, 1);
});

test("Me 必须配 updater：地址只能是规定的清单，公钥是 minisign 公钥", () => {
  assert.deepEqual(meUpdaterFailures({ pubkey: KEY, endpoints: ENDPOINTS }), []);
  assert.equal(meUpdaterFailures(undefined).length, 1);
  assert.equal(
    meUpdaterFailures({ pubkey: KEY, endpoints: ["https://example.com/latest.json"] }).length,
    1,
  );
  assert.equal(meUpdaterFailures({ pubkey: KEY, endpoints: [...ENDPOINTS, GITHUB] }).length, 1);
  assert.equal(meUpdaterFailures({ pubkey: "", endpoints: ENDPOINTS }).length, 1);
  assert.equal(meUpdaterFailures({ pubkey: pubkey("not a key"), endpoints: ENDPOINTS }).length, 1);
  const insecure = {
    pubkey: KEY,
    endpoints: ENDPOINTS,
    dangerousInsecureTransportProtocol: true,
  };
  assert.equal(meUpdaterFailures(insecure).length, 1);
});

test("Me 公钥不能和团队版的相同", () => {
  const updater = { pubkey: KEY, endpoints: ENDPOINTS };
  assert.match(meUpdaterFailures(updater, [undefined, ` ${KEY}\n`])[0], /团队版/);
  assert.deepEqual(
    meUpdaterFailures(updater, [pubkey("untrusted comment: minisign public key: 2\n")]),
    [],
  );
});

test("仓库里的 tauri.me.conf.json 符合规则", () => {
  assert.deepEqual(meUpdaterFailures(readJson(ME_CONF).plugins?.updater), []);
});
