import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { BUILD_CHANNEL, BUILD_CHANNEL_ENV } from "../release-channel.mjs";
import { rpmReleaseConfig } from "./apply-revision.mjs";
import {
  buildSteps,
  frozenRenames,
  helperCopies,
  productProblems,
  smokeHelperPath,
  tauriBuildArgs,
} from "./build-packages-core.mjs";
import { TARGET_TRIPLE } from "./build-sandbox-launcher.mjs";
import { LINUX_PRODUCT, layoutOf, linuxProduct } from "./linux-product.mjs";
import { updaterKeyId } from "./package-product.mjs";
import { SIDECAR_FLAVOR } from "./sidecar-smoke-core.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OFFICIAL = linuxProduct(LINUX_PRODUCT.OFFICIAL);
const ME = linuxProduct(LINUX_PRODUCT.ME);
const PUBKEY = fs.readFileSync(
  path.join(REPO_ROOT, "src-tauri/update-helper/tests/fixtures/pubkey-a.txt"),
  "utf8",
);
const NO_UPDATER = { enabled: false, required: false, pubkey: null, endpoint: null };
const ME_ENDPOINT = ME.updaterManifests.map((manifest) => manifest.endpoint).join(" ");
const meUpdater = (endpoint = ME_ENDPOINT) => ({
  enabled: true,
  required: true,
  pubkey: PUBKEY,
  endpoint,
});
/** 许可定稿以后的 Me（正式渠道只剩更新这一关）。 */
const ME_LICENSED = { ...ME, licenseApproved: true };
const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relative), "utf8"));

test("官方版照旧：不加任何限制", () => {
  for (const channel of Object.values(BUILD_CHANNEL)) {
    assert.deepEqual(
      productProblems({
        product: OFFICIAL,
        channel,
        updater: NO_UPDATER,
        terminalPackages: ["deb"],
      }),
      [],
    );
  }
});

test("只出图形版的形态：要出纯终端包就拒绝", () => {
  const problems = productProblems({
    product: { ...ME, terminal: false },
    channel: BUILD_CHANNEL.INTERNAL,
    updater: NO_UPDATER,
    terminalPackages: ["deb"],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /只出图形版/);
});

test("Me 也出纯终端包（stabledge-me-tui，Q-L1）：开了纯终端包的开关不拦", () => {
  assert.deepEqual(
    productProblems({
      product: ME,
      channel: BUILD_CHANNEL.INTERNAL,
      updater: NO_UPDATER,
      terminalPackages: ["deb", "rpm"],
    }),
    [],
  );
});

test("Me 许可已定稿（FSL-1.1-ALv2，用户 12-16 定）；许可没定稿的形态只能出测试包", () => {
  assert.equal(ME.license, "FSL-1.1-ALv2");
  assert.equal(ME.licenseApproved, true);
  const args = { product: ME, updater: meUpdater(), terminalPackages: [] };
  for (const channel of Object.values(BUILD_CHANNEL)) {
    assert.deepEqual(productProblems({ ...args, channel }), [], channel);
  }
  // 拦截本身还在：许可一旦标回未定稿，正式渠道照样拒绝。
  const pending = { ...args, product: { ...ME, licenseApproved: false } };
  assert.deepEqual(productProblems({ ...pending, channel: BUILD_CHANNEL.INTERNAL }), []);
  const problems = productProblems({ ...pending, channel: BUILD_CHANNEL.RELEASE });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes(ME.license));
  assert.match(problems[0], /还没定稿/);
});

test("Me 不许用官方的更新公钥", () => {
  const banned = { ...ME_LICENSED, forbiddenUpdaterKeyIds: [updaterKeyId(PUBKEY)] };
  const problems = productProblems({
    product: banned,
    channel: BUILD_CHANNEL.INTERNAL,
    updater: meUpdater(),
    terminalPackages: [],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /不能用这把更新公钥/);
});

test("Me 正式包必须带更新，更新地址必须依次是 GitHub 和国内备用两份共用的 latest.json", () => {
  assert.equal(
    ME_ENDPOINT,
    `${ME.homepage}/releases/latest/download/latest.json https://stabledge.cn/me/latest.json`,
  );
  assert.deepEqual(ME.updaterEndpointVariables, []);
  const release = { product: ME_LICENSED, channel: BUILD_CHANNEL.RELEASE, terminalPackages: [] };
  assert.deepEqual(productProblems({ ...release, updater: meUpdater() }), []);
  assert.match(productProblems({ ...release, updater: NO_UPDATER })[0], /必须带应用内更新/);
  assert.match(
    productProblems({ ...release, updater: meUpdater("https://u.example/latest.json") })[0],
    /更新地址必须依次是/,
  );
  assert.match(
    productProblems({ ...release, updater: meUpdater(`${ME_ENDPOINT}?x`) })[0],
    /更新地址必须依次是/,
  );
  // 只写一条、顺序颠倒都不行：更新插件按顺序试，备用地址排错位置就成了首选。
  const [first, second] = ME_ENDPOINT.split(" ");
  for (const wrong of [second, `${second} ${first}`]) {
    assert.match(productProblems({ ...release, updater: meUpdater(wrong) })[0], /必须依次是/);
  }
  // 分隔用的是空白，换行写也认。
  assert.deepEqual(productProblems({ ...release, updater: meUpdater(`${first}\n${second}`) }), []);
});

test("Me 的辅助程序从冻结名（-me 后缀）复制成包里的名字", () => {
  const layout = layoutOf(ME);
  const conf = readJson(ME.tauriConfigs.at(-1));
  assert.deepEqual(helperCopies(conf, ME), [
    {
      from: `src-tauri/binaries/agent-sidecar-me-${TARGET_TRIPLE}`,
      to: `src-tauri/binaries/${layout.sidecarName}-${TARGET_TRIPLE}`,
    },
    {
      from: `src-tauri/binaries/channel-connector-me-${TARGET_TRIPLE}`,
      to: `src-tauri/binaries/${layout.connectorName}-${TARGET_TRIPLE}`,
    },
  ]);
  const official = readJson(OFFICIAL.tauriConfigs.at(-1));
  assert.throws(() => helperCopies(official, ME), /应为 binaries\/stabledge-me-/);
});

test("冻结后冒烟：起的是进包的那一份，官方版按 release 起、Me 按 me 起", () => {
  const smokeArgs = (product) =>
    buildSteps({
      repoRoot: REPO_ROOT,
      node: "node",
      cacheDir: null,
      version: "0.1.0",
      rpmRelease: rpmReleaseConfig("1"),
      updater: NO_UPDATER,
      updaterOverride: null,
      artifacts: { deb: "a.deb", rpm: "a.rpm", debBuilt: "a.deb", terminal: {} },
      env: {},
      product,
    })
      .find((step) => step.id === "helpers")
      .tasks.find((task) => task.label === "sidecar-smoke").args;
  for (const [product, flavor] of [
    [OFFICIAL, SIDECAR_FLAVOR.RELEASE],
    [ME, SIDECAR_FLAVOR.ME],
  ]) {
    assert.equal(product.sidecarFlavor, flavor);
    const packaged = helperCopies(readJson(product.tauriConfigs.at(-1)), product)[0].to;
    assert.equal(smokeHelperPath(product), packaged);
    assert.deepEqual(smokeArgs(product), [
      "scripts/linux/sidecar-smoke.mjs",
      "--binary",
      packaged,
      "--flavor",
      flavor,
    ]);
  }
});

test("check:release：官方版沿用出包渠道，Me 按 me 渠道查（不带我们的服务器表）", () => {
  const releaseCheck = (product) =>
    buildSteps({
      repoRoot: REPO_ROOT,
      node: "node",
      cacheDir: null,
      version: "0.1.0",
      rpmRelease: rpmReleaseConfig("1"),
      updater: NO_UPDATER,
      updaterOverride: null,
      artifacts: { deb: "a.deb", rpm: "a.rpm", debBuilt: "a.deb", terminal: {} },
      env: {},
      product,
    })
      .find((step) => step.id === "gates")
      .tasks.find((task) => task.label === "check:release");
  assert.deepEqual(releaseCheck(OFFICIAL).env, {});
  assert.deepEqual(releaseCheck(ME).env, { [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.ME });
});

test("build.py 只出团队版名字：Me 先复制成 -me 冻结名，官方版名字相同不动", () => {
  assert.deepEqual(frozenRenames(ME), [
    {
      from: `src-tauri/binaries/agent-sidecar-${TARGET_TRIPLE}`,
      to: `src-tauri/binaries/agent-sidecar-me-${TARGET_TRIPLE}`,
    },
    {
      from: `src-tauri/binaries/channel-connector-${TARGET_TRIPLE}`,
      to: `src-tauri/binaries/channel-connector-me-${TARGET_TRIPLE}`,
    },
  ]);
  assert.deepEqual(frozenRenames(OFFICIAL), []);
});

test("Me 打包多开 me feature，按顺序叠三份配置", () => {
  const args = tauriBuildArgs(rpmReleaseConfig("2"), null, ME);
  assert.equal(args[args.indexOf("--features") + 1], "gui,me");
  const configs = args.flatMap((arg, index) => (args[index - 1] === "--config" ? [arg] : []));
  assert.deepEqual(configs.slice(0, ME.tauriConfigs.length), ME.tauriConfigs);
  const official = tauriBuildArgs(rpmReleaseConfig("2"), null, OFFICIAL);
  assert.equal(official[official.indexOf("--features") + 1], "gui");
});
