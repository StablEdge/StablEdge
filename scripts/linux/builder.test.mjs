/**
 * 构建镜像里装的 Node 必须和随包带的是同一版、同一个文件：版本和校验值在镜像定义里各写了一遍
 *（镜像要能脱离仓库单独构建），这里和锁文件比对，免得只升了一边。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { MAX_GLIBC_VERSION } from "./package-constants.mjs";

const CONTAINERFILE = readFileSync(new URL("./builder/Containerfile", import.meta.url), "utf-8");
const LOCK = JSON.parse(readFileSync(new URL("./runtimes.lock.json", import.meta.url), "utf-8"));
const ARG_LINE = /^ARG ([A-Z0-9_]+)=(.*)$/;
const BUILD_ARCH = "x86_64";
/** 基础镜像的发行版本 → 它自带的 glibc。换基础镜像时要在这里登记，并同步包检查的上限。 */
const BASE_GLIBC = { "ubuntu:22.04": "2.35" };

function buildArgs() {
  const args = new Map();
  for (const line of CONTAINERFILE.split(/\r?\n/)) {
    const match = ARG_LINE.exec(line);
    if (match) args.set(match[1], match[2]);
  }
  return args;
}

test("构建镜像里的 Node 版本和校验值与锁文件一致", () => {
  const args = buildArgs();
  const node = LOCK.runtimes.node;
  assert.equal(args.get("NODE_VERSION"), node.version);
  assert.equal(args.get("NODE_SHA256"), node.archs[BUILD_ARCH].sha256);
  assert.equal(args.get("NODE_DIST"), node.defaultMirror);
});

test("镜像备好了普通用户出包要的两样：能写的 cargo 家目录、能写的 HOME", () => {
  // 出包脚本拒绝 root（build-packages-core.mjs 的 preflightProblems）；镜像里少了这两样，普通用户第一步就写不进去。
  assert.match(CONTAINERFILE, /^\s*chmod 1777 "\$\{CARGO_HOME\}";/m);
  const home = /^ENV HOME=(\S+)$/m.exec(CONTAINERFILE)?.[1];
  assert.ok(home, "没有设 HOME");
  assert.ok(CONTAINERFILE.includes(`mkdir -m 1777 ${home}`), `没有建能写的 ${home}`);
  assert.match(CONTAINERFILE, /^#\s+podman run --rm --userns=keep-id /m);
});

test("镜像里的 Rust 工具链带 clippy：门禁的 check:clippy-linux 在这个镜像里跑", () => {
  // minimal 这一档不带 clippy，要在装工具链的那一行单独点。
  const install = /rustup-init -y [^;]*;/s.exec(CONTAINERFILE)?.[0] ?? "";
  assert.match(install, /--profile minimal\b/);
  assert.match(install, /--component clippy\b/);
});

test("镜像里有给宿主单测备钥匙串要的三样：会话总线、钥匙串服务、存取一条用的小工具", () => {
  // 门禁跑宿主单测时套一条自己的会话总线并起钥匙串；少了哪一样，要真钥匙串的用例在容器里就不过。
  // dbus 在 22.04 上本来会被别的包带进来，这里要它被点名写着，不靠别人带。
  const install = /apt-get install -y --no-install-recommends ([^;]*);/s.exec(CONTAINERFILE)?.[1];
  assert.ok(install, "没找到装系统包的那一行");
  const packages = install.split(/[\s\\]+/).filter(Boolean);
  for (const name of ["dbus", "gnome-keyring", "libsecret-tools"]) {
    assert.ok(packages.includes(name), `系统包里没有 ${name}`);
  }
});

test("镜像里有专注要的四个开发包：PipeWire 的头文件，和给它生成绑定要的 clang", () => {
  // 主程序动态链接 libpipewire；少了头文件或 clang，带专注的头在镜像里编不过。都要点名写着，不靠别人带。
  const install = /apt-get install -y --no-install-recommends ([^;]*);/s.exec(CONTAINERFILE)?.[1];
  assert.ok(install, "没找到装系统包的那一行");
  const packages = install.split(/[\s\\]+/).filter(Boolean);
  for (const name of ["clang", "libclang-dev", "libpipewire-0.3-dev", "libspa-0.2-dev"]) {
    assert.ok(packages.includes(name), `系统包里没有 ${name}`);
  }
});

test("基础镜像自带的 glibc 就是包检查允许的上限", () => {
  const base = buildArgs().get("BASE_IMAGE");
  const known = Object.keys(BASE_GLIBC).find((name) => base.endsWith(`/${name}`));
  assert.ok(known, `没登记过的基础镜像：${base}`);
  assert.equal(BASE_GLIBC[known], MAX_GLIBC_VERSION);
});
