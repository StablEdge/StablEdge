import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  BUNDLED_PROGRAM,
  INSTALL_PREFIX,
  LIBPYTHON_PATTERN,
  PKG_KIND,
  PYTHON_INSTALL_DIR,
} from "./package-constants.mjs";
import {
  DYNAMIC_TAG,
  PROGRAM_TYPE_DYNAMIC,
  buildElf,
  withProgramHeaders,
} from "./package-elf-testkit.mjs";
import { CheckError, libpythonNeededFailures } from "./package-io.mjs";
import { RUNTIME_INSTALL_DIR, omittedFailures } from "./package-omitted.mjs";
import {
  AFTER_FREEZE_OMIT_RULES,
  OMIT_RULES,
  PACKAGED_OMIT_RULES,
  RUNTIME_NAMES,
} from "./runtimes-constants.mjs";

const LIBPYTHON = `${INSTALL_PREFIX}/python/lib/libpython3.12.so.1.0`;
const LIBPYTHON_SHIM = `${INSTALL_PREFIX}/python/lib/libpython3.so`;

const DYNLOAD = `${INSTALL_PREFIX}/python/lib/python3.12/lib-dynload`;
const CRYPT_SO = `${DYNLOAD}/_crypt.cpython-312-x86_64-linux-gnu.so`;
const OLDER_DYNLOAD = `${INSTALL_PREFIX}/python/lib/python3.11/lib-dynload`;
/** 准备好的包里该有的样子：_crypt 不在，名字沾边的都在。 */
const CLEAN_PATHS = [
  `${DYNLOAD}/.empty`,
  `${INSTALL_PREFIX}/python/lib/python3.12/crypt.py`,
  `${INSTALL_PREFIX}/python/lib/python3.12/site-packages/pypdf/_crypt_providers/_cryptography.py`,
  BUNDLED_PROGRAM.PYTHON3,
  BUNDLED_PROGRAM.NODE,
  BUNDLED_PROGRAM.RG,
];

function entries(paths) {
  return paths.map((path) => ({ path }));
}

test("每样运行时都登记了装好后的目录，和包检查找程序的位置是同一处", () => {
  assert.deepEqual(Object.keys(RUNTIME_INSTALL_DIR).sort(), [...RUNTIME_NAMES].sort());
  assert.ok(BUNDLED_PROGRAM.PYTHON3.startsWith(`${RUNTIME_INSTALL_DIR.python}/`));
  assert.ok(BUNDLED_PROGRAM.NODE.startsWith(`${RUNTIME_INSTALL_DIR.node}/`));
  assert.ok(BUNDLED_PROGRAM.RG.startsWith(`${RUNTIME_INSTALL_DIR.ripgrep}/`));
});

test("该去掉的文件不在包里：通过", () => {
  assert.deepEqual(omittedFailures(entries(CLEAN_PATHS)), []);
});

test("_crypt 扩展模块还在包里：报出来，带上是什么和完整路径", () => {
  const failures = omittedFailures(entries([...CLEAN_PATHS, CRYPT_SO]));
  assert.equal(failures.length, 1);
  assert.ok(failures[0].includes(CRYPT_SO));
  assert.ok(failures[0].includes(OMIT_RULES.python[0].what));
});

test("瘦身-8：解释器的共享库和它的空壳还在包里，各报一项（它们是冻结之后才去掉的，包检查两张表都查）", () => {
  const failures = omittedFailures(entries([...CLEAN_PATHS, LIBPYTHON, LIBPYTHON_SHIM]));
  assert.equal(failures.length, 2);
  assert.ok(failures[0].includes(LIBPYTHON) && failures[1].includes(LIBPYTHON_SHIM));
  assert.deepEqual(omittedFailures(entries([...CLEAN_PATHS, LIBPYTHON]), OMIT_RULES), []);
  for (const name of RUNTIME_NAMES) {
    assert.deepEqual(PACKAGED_OMIT_RULES[name], [
      ...OMIT_RULES[name],
      ...AFTER_FREEZE_OMIT_RULES[name],
    ]);
  }
});

/** 假的「从包里取文件」：把 files（装好后的路径 → 内容）里的都写到 dir 下，记下取的通配写法。 */
function fakeExtract(files, seen) {
  return (kind, file, dir, pattern) => {
    seen.push(pattern);
    for (const [installed, content] of Object.entries(files)) {
      const target = path.join(dir, installed);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
  };
}

const loadable = (...libraries) =>
  withProgramHeaders(
    buildElf(
      [],
      [...libraries.map((library) => [DYNAMIC_TAG.NEEDED, library]), [DYNAMIC_TAG.END, ""]],
    ),
    [PROGRAM_TYPE_DYNAMIC],
  );

test("瘦身-8：包里内置 Python 目录下没有一个 ELF 点名要解释器的共享库；要的逐个报出来", () => {
  for (const name of [
    "libpython3.12.so.1.0",
    "libpython3.so",
    "$ORIGIN/../lib/libpython3.12.so.1.0",
  ]) {
    assert.ok(LIBPYTHON_PATTERN.test(name), name);
  }
  for (const name of ["libpthread.so.0", "libpython3.12.a", "libpython3.12.so.1.0.bak"]) {
    assert.ok(!LIBPYTHON_PATTERN.test(name), name);
  }
  const python3 = BUNDLED_PROGRAM.PYTHON3;
  const extension = `${PYTHON_INSTALL_DIR}/lib/python3.12/lib-dynload/_ssl.cpython-312-x86_64-linux-gnu.so`;
  const clean = {
    [python3]: loadable("libpthread.so.0", "libc.so.6"),
    [extension]: loadable("libssl.so.3"),
  };
  const seen = [];
  assert.deepEqual(libpythonNeededFailures(PKG_KIND.DEB, "x.deb", fakeExtract(clean, seen)), []);
  // 取的是整个内置 Python 目录，不带开头的 /。
  assert.deepEqual(seen, [`${PYTHON_INSTALL_DIR.slice(1)}/*`]);

  const broken = {
    ...clean,
    [python3]: loadable("libpython3.12.so.1.0", "libc.so.6"),
    [`${PYTHON_INSTALL_DIR}/lib/stub.so`]: loadable("$ORIGIN/../lib/libpython3.so"),
    // 不是 ELF 的不管。
    [`${PYTHON_INSTALL_DIR}/lib/python3.12/os.py`]: "import abc\n",
  };
  const failures = libpythonNeededFailures(PKG_KIND.RPM, "x.rpm", fakeExtract(broken, []));
  assert.equal(failures.length, 2);
  assert.ok(failures.some((line) => line.startsWith(`${python3} 要 libpython3.12.so.1.0`)));
  assert.ok(failures.some((line) => line.includes("lib/stub.so 要 $ORIGIN/../lib/libpython3.so")));
});

test("瘦身-8：取不出、取出来是空的，都算不合格，不当成没人要", () => {
  const failing = () => {
    throw new CheckError(1, "tar: Not found in archive");
  };
  const [failure] = libpythonNeededFailures(PKG_KIND.DEB, "x.deb", failing);
  assert.match(failure, /取不出 .*python.*tar: Not found in archive/);
  const empty = libpythonNeededFailures(PKG_KIND.RPM, "x.rpm", () => {});
  assert.equal(empty.length, 1);
  assert.match(empty[0], /目录不存在/);
});

test("只在对应运行时的目录里找：同名文件出现在别的目录不算", () => {
  const elsewhere = CRYPT_SO.replace(RUNTIME_INSTALL_DIR.python, RUNTIME_INSTALL_DIR.node);
  assert.deepEqual(omittedFailures(entries([...CLEAN_PATHS, elsewhere])), []);
});

test("一条规则对上几个文件只报一项，几个路径都列出来", () => {
  const other = `${OLDER_DYNLOAD}/_crypt.cpython-311-x86_64-linux-gnu.so`;
  const failures = omittedFailures(entries([CRYPT_SO, other]));
  assert.equal(failures.length, 1);
  assert.ok(failures[0].includes(CRYPT_SO) && failures[0].includes(other));
});
