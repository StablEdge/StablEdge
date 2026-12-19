import assert from "node:assert/strict";
import test from "node:test";

import fs from "node:fs";
import path from "node:path";

import {
  ME_CONF,
  ME_MACOS_CONF,
  ME_UPDATER_ENDPOINTS,
  macosConfigFailures,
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

// mac 分支（保护清单 §98）：Me 的 mac 叠加配置与合盖助手名字。
const FLAVOR = {
  team: { APP_IDENTIFIER: "com.agent-desktop.app", DISPLAY_NAME: "StablEdge" },
  me: { APP_IDENTIFIER: "com.stabledge.me", DISPLAY_NAME: "StablEdge Me" },
};
const SRC_TAURI = path.dirname(ME_MACOS_CONF);
const realRead = (rel) => fs.readFileSync(path.join(SRC_TAURI, rel), "utf-8");

/** 在仓库文件上改一处：`patch(rel, text)` 返回改后的文本。 */
const readWith = (target, patch) => (rel) =>
  rel === target ? patch(realRead(rel)) : realRead(rel);
const editMe = (edit) =>
  readWith("tauri.me.macos.conf.json", (text) => {
    const conf = JSON.parse(text);
    edit(conf);
    return JSON.stringify(conf);
  });

test("仓库里的 tauri.me.macos.conf.json 符合规则", () => {
  assert.deepEqual(macosConfigFailures(FLAVOR), []);
});

test("mac 窗口要与团队版 mac 配置一致、title 用 Me 的名字", () => {
  const decorations = editMe((c) => (c.app.windows[0].decorations = false));
  assert.match(macosConfigFailures(FLAVOR, decorations)[0], /app\.windows/);
  const title = editMe((c) => (c.app.windows[0].title = "StablEdge"));
  assert.match(macosConfigFailures(FLAVOR, title)[0], /title/);
  const targets = editMe((c) => (c.bundle.targets = ["nsis"]));
  assert.match(macosConfigFailures(FLAVOR, targets)[0], /targets/);
});

test("合盖助手：团队版那一份必须去掉，Me 的名字不能和团队版重名", () => {
  const keepTeam = editMe((c) => delete c.bundle.macOS.files["MacOS/stabledge-lid-helper"]);
  assert.match(macosConfigFailures(FLAVOR, keepTeam)[0], /置 null/);
  const label = readWith("lid-helper/com.stabledge.me.lidhelper.plist", (t) =>
    t.replace(
      "<string>com.stabledge.me.lidhelper</string>",
      "<string>com.agent-desktop.app.lidhelper</string>",
    ),
  );
  assert.match(macosConfigFailures(FLAVOR, label)[0], /Label/);
  const mach = readWith("lid-helper/com.stabledge.me.lidhelper.plist", (t) =>
    t.replace(
      "<key>com.stabledge.me.lidhelper</key>",
      "<key>com.agent-desktop.app.lidhelper</key>",
    ),
  );
  assert.match(macosConfigFailures(FLAVOR, mach)[0], /MachServices/);
  const program = readWith("lid-helper/com.stabledge.me.lidhelper.plist", (t) =>
    t.replace("stabledge-lid-helper-me", "stabledge-lid-helper"),
  );
  assert.match(macosConfigFailures(FLAVOR, program)[0], /BundleProgram/);
  const build = editMe(
    (c) => (c.build.beforeBuildCommand = "node scripts/build-lid-helper-macos.mjs"),
  );
  assert.match(macosConfigFailures(FLAVOR, build)[0], /beforeBuildCommand/);
});
