import assert from "node:assert/strict";
import test from "node:test";

import {
  LINUX_ENDPOINT_VARIABLES,
  UpdaterConfigError,
  resolveUpdaterConfig,
  splitUpdaterEndpoints,
  updaterConfigOverride,
} from "./release-updater.mjs";

const KEY = "PRIVATE-KEY";
const PUBKEY = "PUBLIC-KEY";
const ENDPOINT = "https://updates.example/{{target}}/{{current_version}}";
const LINUX_ENDPOINT = "https://updates.example/{{bundle_type}}/{{current_version}}";
const DESKTOP_FULL = {
  TAURI_SIGNING_PRIVATE_KEY: KEY,
  STABLEDGE_UPDATER_PUBKEY: PUBKEY,
  STABLEDGE_UPDATER_ENDPOINT: ENDPOINT,
};
const LINUX_FULL = { STABLEDGE_UPDATER_PUBKEY: PUBKEY, STABLEDGE_UPDATER_ENDPOINT: LINUX_ENDPOINT };
const DESKTOP_PLATFORMS = ["win32", "darwin"];

function rejects(platform, env, pattern) {
  assert.throws(
    () => resolveUpdaterConfig(platform, env),
    (err) => err instanceof UpdaterConfigError && pattern.test(err.message),
    `${platform} ${JSON.stringify(env)}`,
  );
}

// ---- Windows、macOS：下面三组锁住改成纯函数之前 release.mjs 的行为 ----

test("Windows、macOS 全有：带更新，打包时当场出更新签名；配置里公钥、地址、createUpdaterArtifacts 都有", () => {
  for (const platform of DESKTOP_PLATFORMS) {
    const updater = resolveUpdaterConfig(platform, {
      ...DESKTOP_FULL,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "pw",
    });
    assert.equal(updater.enabled, true);
    assert.equal(updater.signArtifacts, true);
    assert.equal(updater.required, false);
    assert.equal(updater.privateKey, KEY);
    assert.equal(updater.password, "pw");
    assert.deepEqual(updaterConfigOverride(updater), {
      bundle: { createUpdaterArtifacts: true },
      plugins: { updater: { pubkey: PUBKEY, endpoints: [ENDPOINT] } },
    });
  }
});

test("Windows、macOS 全无：不带更新，配置里什么都不加；口令单独给了也不算半配置", () => {
  for (const platform of DESKTOP_PLATFORMS) {
    for (const env of [{}, { TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "pw" }]) {
      const updater = resolveUpdaterConfig(platform, env);
      assert.equal(updater.enabled, false);
      assert.equal(updater.signArtifacts, false);
      assert.equal(updaterConfigOverride(updater), null);
    }
  }
});

test("Windows、macOS 半配置：私钥、公钥、地址缺任何一样或两样都报错，空字符串算没给", () => {
  const names = Object.keys(DESKTOP_FULL);
  for (const platform of DESKTOP_PLATFORMS) {
    for (const missing of names) {
      rejects(platform, { ...DESKTOP_FULL, [missing]: undefined }, /半配置/);
      rejects(platform, { ...DESKTOP_FULL, [missing]: "" }, /半配置/);
      rejects(platform, { [missing]: DESKTOP_FULL[missing] }, /半配置/);
    }
  }
});

test("Windows、macOS 的开关：必须带却没配报错；强制不带时配齐了也不带；值只认 0 和 1", () => {
  for (const platform of DESKTOP_PLATFORMS) {
    rejects(platform, { STABLEDGE_UPDATER_REQUIRED: "1" }, /REQUIRED=1/);
    rejects(platform, { STABLEDGE_UPDATER_REQUIRED: "yes" }, /只允许 0 \/ 1/);
    const required = resolveUpdaterConfig(platform, {
      ...DESKTOP_FULL,
      STABLEDGE_UPDATER_REQUIRED: "1",
    });
    assert.deepEqual([required.enabled, required.required], [true, true]);
    const off = resolveUpdaterConfig(platform, {
      ...DESKTOP_FULL,
      STABLEDGE_UPDATER_REQUIRED: "0",
    });
    assert.deepEqual([off.enabled, off.signArtifacts, off.required], [false, false, false]);
    assert.equal(updaterConfigOverride(off), null);
  }
});

test("地址必须是 HTTPS；显式放开后可以不是，并在配置里标明", () => {
  const insecure = { ...DESKTOP_FULL, STABLEDGE_UPDATER_ENDPOINT: "http://127.0.0.1/{{target}}" };
  rejects("win32", insecure, /必须使用 HTTPS/);
  const allowed = resolveUpdaterConfig("win32", {
    ...insecure,
    STABLEDGE_UPDATER_ALLOW_INSECURE: "1",
  });
  assert.equal(
    updaterConfigOverride(allowed).plugins.updater.dangerousInsecureTransportProtocol,
    true,
  );
  rejects(
    "linux",
    { ...LINUX_FULL, STABLEDGE_UPDATER_ENDPOINT: "http://h/{{bundle_type}}" },
    /HTTPS/,
  );
});

// ---- Linux ----

test("Linux 公钥和地址都给：带更新，但不出更新签名，配置里不打开 createUpdaterArtifacts", () => {
  const updater = resolveUpdaterConfig("linux", LINUX_FULL);
  assert.deepEqual([updater.enabled, updater.signArtifacts], [true, false]);
  assert.deepEqual(updaterConfigOverride(updater), {
    plugins: { updater: { pubkey: PUBKEY, endpoints: [LINUX_ENDPOINT] } },
  });
});

test("Linux 都不给：不带更新；只给一个报错；必须带却没配齐报错；强制不带时配齐了也不带", () => {
  const none = resolveUpdaterConfig("linux", {});
  assert.deepEqual([none.enabled, none.signArtifacts], [false, false]);
  assert.equal(updaterConfigOverride(none), null);
  rejects("linux", { STABLEDGE_UPDATER_PUBKEY: PUBKEY }, /半配置/);
  rejects("linux", { STABLEDGE_UPDATER_ENDPOINT: LINUX_ENDPOINT }, /半配置/);
  rejects("linux", { STABLEDGE_UPDATER_REQUIRED: "1" }, /公钥或 endpoint 未配置/);
  const off = resolveUpdaterConfig("linux", { ...LINUX_FULL, STABLEDGE_UPDATER_REQUIRED: "0" });
  assert.equal(off.enabled, false);
});

test("Linux 环境里有更新私钥或它的口令就拒绝，不是忽略：配齐了、没配、强制不带都一样", () => {
  for (const secret of ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"]) {
    const pattern = new RegExp(`${secret}.*不上 Linux 构建机`);
    rejects("linux", { ...LINUX_FULL, [secret]: "x" }, pattern);
    rejects("linux", { [secret]: "x" }, pattern);
    rejects("linux", { [secret]: "x", STABLEDGE_UPDATER_REQUIRED: "0" }, pattern);
  }
});

test("Linux 的地址必须带区分包类型的变量；要求哪些变量是一张表，不写死在判断里", () => {
  assert.deepEqual([...LINUX_ENDPOINT_VARIABLES], ["{{bundle_type}}"]);
  rejects("linux", { ...LINUX_FULL, STABLEDGE_UPDATER_ENDPOINT: ENDPOINT }, /\{\{bundle_type\}\}/);
  // Windows、macOS 没有这个要求。
  assert.equal(resolveUpdaterConfig("win32", DESKTOP_FULL).enabled, true);
});

// ---- 几条地址（备用地址）----

test("地址变量里按顺序写几条（空白隔开）：原样按顺序进配置，每条各自查 HTTPS 和变量", () => {
  const backup = "https://backup.example/{{bundle_type}}/latest.json";
  const env = { ...LINUX_FULL, STABLEDGE_UPDATER_ENDPOINT: `${backup}\n  ${LINUX_ENDPOINT} ` };
  const updater = resolveUpdaterConfig("linux", env);
  assert.deepEqual(updater.endpoints, [backup, LINUX_ENDPOINT]);
  assert.deepEqual(updaterConfigOverride(updater).plugins.updater.endpoints, [
    backup,
    LINUX_ENDPOINT,
  ]);
  const insecure = `http://backup.example/{{bundle_type}} ${LINUX_ENDPOINT}`;
  rejects("linux", { ...LINUX_FULL, STABLEDGE_UPDATER_ENDPOINT: insecure }, /HTTPS/);
  const noVariable = `${LINUX_ENDPOINT} https://backup.example/latest.json`;
  rejects(
    "linux",
    { ...LINUX_FULL, STABLEDGE_UPDATER_ENDPOINT: noVariable },
    /\{\{bundle_type\}\}/,
  );
  assert.deepEqual(splitUpdaterEndpoints(undefined), []);
  // 只写一条时和以前一样。
  assert.deepEqual(resolveUpdaterConfig("linux", LINUX_FULL).endpoints, [LINUX_ENDPOINT]);
});
