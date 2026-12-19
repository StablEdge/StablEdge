import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parseDebFields } from "./package-core.mjs";
import {
  MAX_PACKAGE_BYTES,
  RPM_REMOVAL_QUERIES,
  debUpdaterFacts,
  rpmFactsQuery,
  rpmUpdaterFacts,
  updaterFailures,
} from "./package-updater-rules.mjs";

const HELPER_CONSTANTS_URL = new URL(
  "../../src-tauri/update-helper/src/constants.rs",
  import.meta.url,
);
/** 第九轮的包上实测的数（11-23 只读查的）：deb 355 MB、rpm 356 MB。 */
const ROUND9_DEB_BYTES = 354_633_826;
const ROUND9_RPM_BYTES = 355_567_570;
const ROUND9_DEB_FIELDS = `Package: stabledge
Version: 0.4.5-1
Architecture: amd64
Installed-Size: 769650
Maintainer: StablEdge <info@stabledge.com>
Priority: optional
Depends: git, bubblewrap
Description: StablEdge desktop AI agent
 StablEdge runs agent tasks on your own computer.
`;
const SEP = "\u001f";
const ROUND9_RPM_FACTS = `0${SEP}779404862`;
const NO_REMOVALS = { Conflicts: "", Obsoletes: "" };

const debFacts = (text) => debUpdaterFacts(parseDebFields(text));

function assertOneFailure(failures, pattern) {
  assert.equal(failures.length, 1, failures.join(" | "));
  assert.match(failures[0], pattern);
}

test("第九轮的两个包：小程序会看的几项都合格", () => {
  assert.deepEqual(updaterFailures(debFacts(ROUND9_DEB_FIELDS), ROUND9_DEB_BYTES), []);
  const rpm = rpmUpdaterFacts(ROUND9_RPM_FACTS, NO_REMOVALS);
  assert.equal(rpm.installedSize, "779404862");
  assert.equal(rpm.epoch, "0");
  assert.deepEqual(updaterFailures(rpm, ROUND9_RPM_BYTES), []);
});

test("包文件的上限和小程序里的是同一个数；正好等于上限可以，多一个字节不行", () => {
  const rust = readFileSync(HELPER_CONSTANTS_URL, "utf8");
  assert.match(rust, /pub const MAX_PACKAGE_BYTES: u64 = 2 \* GIB;/);
  assert.match(rust, /const GIB: u64 = 1024 \* MIB;/);
  assert.match(rust, /const MIB: u64 = 1024 \* 1024;/);
  assert.equal(MAX_PACKAGE_BYTES, 2 * 1024 * 1024 * 1024);
  const facts = debFacts(ROUND9_DEB_FIELDS);
  assert.deepEqual(updaterFailures(facts, MAX_PACKAGE_BYTES), []);
  assertOneFailure(updaterFailures(facts, MAX_PACKAGE_BYTES + 1), /超过更新安装小程序肯收的上限/);
});

test("安装后大小：没写、是 0、不是数字都算没写", () => {
  const without = ROUND9_DEB_FIELDS.replace("Installed-Size: 769650\n", "");
  assertOneFailure(
    updaterFailures(debFacts(without), ROUND9_DEB_BYTES),
    /没有写安装后大小（Installed-Size 是 ""）/,
  );
  for (const size of ["0", "(none)", "", "12 MB"]) {
    const rpm = rpmUpdaterFacts(`0${SEP}${size}`, NO_REMOVALS);
    assertOneFailure(updaterFailures(rpm, ROUND9_RPM_BYTES), /没有写安装后大小（LONGSIZE 是/);
  }
});

test("rpm 查的两个字段和小程序读的一样；epoch 没写时打 0，大于 0 不行，deb 不在这里查", () => {
  assert.equal(rpmFactsQuery(), `%{EPOCHNUM}${SEP}%{LONGSIZE}`);
  const rpm = rpmUpdaterFacts(`1${SEP}779404862`, NO_REMOVALS);
  assertOneFailure(updaterFailures(rpm, ROUND9_RPM_BYTES), /epoch 是 "1"，应该没有或是 0/);
  assert.equal(debFacts(ROUND9_DEB_FIELDS).epoch, null);
});

test("要卸掉别的包的声明：deb 的 Conflicts、Breaks，rpm 的 Conflicts、Obsoletes，各自报出来", () => {
  const deb = `${ROUND9_DEB_FIELDS}Conflicts: agent-desktop\nBreaks: stabledge-internal (<< 0.4)\n`;
  const debFailures = updaterFailures(debFacts(deb), ROUND9_DEB_BYTES);
  assert.equal(debFailures.length, 2, debFailures.join(" | "));
  assert.match(debFailures[0], /包声明了 Conflicts（agent-desktop）/);
  assert.match(debFailures[1], /包声明了 Breaks（stabledge-internal \(<< 0\.4\)）/);

  assert.deepEqual(RPM_REMOVAL_QUERIES, { Conflicts: "--conflicts", Obsoletes: "--obsoletes" });
  const rpm = rpmUpdaterFacts(ROUND9_RPM_FACTS, {
    Conflicts: "\n",
    Obsoletes: "agent-desktop\nold-name < 1\n",
  });
  assertOneFailure(
    updaterFailures(rpm, ROUND9_RPM_BYTES),
    /包声明了 Obsoletes（agent-desktop；old-name < 1）/,
  );
});
