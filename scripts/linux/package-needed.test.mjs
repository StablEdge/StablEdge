/** 纯终端包「声明的硬依赖盖住了程序点名要的库」的判定。 */
import assert from "node:assert/strict";
import test from "node:test";

import { HOST_PROGRAM, PKG_KIND } from "./package-constants.mjs";
import { NEEDED_DEPENDS, neededDependFailures } from "./package-needed.mjs";

const GLIBC = { [PKG_KIND.DEB]: "libc6", [PKG_KIND.RPM]: "glibc" };
const HOST_LIBRARIES = [
  "libdbus-1.so.3",
  "libssl.so.3",
  "libcrypto.so.3",
  "libgcc_s.so.1",
  "libc.so.6",
];

test("登记表：每个库两种包都写了依赖", () => {
  for (const [library, depends] of Object.entries(NEEDED_DEPENDS)) {
    assert.deepEqual(Object.keys(depends).sort(), Object.values(PKG_KIND).sort(), library);
  }
});

test("都盖住了：没有问题；glibc 自己的库和 libgcc_s 只看 glibc 那一条", () => {
  const deb = ["git", "libdbus-1-3", "libssl3", "libc6"];
  assert.deepEqual(
    neededDependFailures(PKG_KIND.DEB, HOST_PROGRAM, HOST_LIBRARIES, deb, GLIBC.deb),
    [],
  );
  const rpm = [
    "git",
    "libdbus-1.so.3()(64bit)",
    "libssl.so.3()(64bit)",
    "libcrypto.so.3()(64bit)",
    "glibc",
  ];
  assert.deepEqual(
    neededDependFailures(PKG_KIND.RPM, HOST_PROGRAM, HOST_LIBRARIES, rpm, GLIBC.rpm),
    [],
  );
  assert.deepEqual(neededDependFailures(PKG_KIND.DEB, HOST_PROGRAM, [], [], GLIBC.deb), []);
});

test("漏了依赖、没登记的库、glibc 那一条不在，逐个报出来", () => {
  const failures = neededDependFailures(
    PKG_KIND.DEB,
    HOST_PROGRAM,
    ["libdbus-1.so.3", "libgtk-3.so.0", "libm.so.6"],
    ["libssl3"],
    GLIBC.deb,
  );
  assert.deepEqual(failures, [
    `${HOST_PROGRAM} 要 libdbus-1.so.3，依赖里却没有 libdbus-1-3`,
    `${HOST_PROGRAM} 要 libgtk-3.so.0，这个库还没登记该由哪个包提供（package-needed.mjs）`,
    `${HOST_PROGRAM} 要 libm.so.6，依赖里却没有 libc6`,
  ]);
  // rpm 写的是库名，deb 的包名在 rpm 里不算。
  const rpm = neededDependFailures(
    PKG_KIND.RPM,
    HOST_PROGRAM,
    ["libssl.so.3"],
    ["libssl3"],
    GLIBC.rpm,
  );
  assert.deepEqual(rpm, [`${HOST_PROGRAM} 要 libssl.so.3，依赖里却没有 libssl.so.3()(64bit)`]);
});
