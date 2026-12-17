import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { INSTALL_PREFIX } from "./package-constants.mjs";
import {
  lockedPythonLibFailures,
  packagedPythonLibs,
  pythonLibFailures,
} from "./package-python-libs.mjs";
import { parseLock } from "./python-libs-core.mjs";
import { PYTHON_LIBS_LOCK_PATH } from "./runtimes-check.mjs";

const SITE = `${INSTALL_PREFIX}/python/lib/python3.12/site-packages`;
const LOCK = [
  { name: "python-docx", version: "1.2.0" },
  { name: "pyyaml", version: "6.0.3" },
  { name: "pdfminer-six", version: "20260107" },
];

function metadata(dir) {
  return { path: `${SITE}/${dir}.dist-info/METADATA` };
}

const GOOD = [
  metadata("python_docx-1.2.0"),
  metadata("PyYAML-6.0.3"),
  metadata("pdfminer_six-20260107"),
  metadata("pip-24.3.1"),
  // 不是登记文件的都不认：库自己的目录、登记目录里别的文件、别处同名的目录。
  { path: `${SITE}/yaml/__init__.py` },
  { path: `${SITE}/python_docx-1.2.0.dist-info/RECORD` },
  { path: `${INSTALL_PREFIX}/node/lib/extra-9.9.9.dist-info/METADATA` },
];

test("包里装着的库：认 <名字>-<版本>.dist-info/METADATA，名字按规范写法", () => {
  assert.deepEqual(
    [...packagedPythonLibs(GOOD)],
    [
      ["python-docx", ["1.2.0"]],
      ["pyyaml", ["6.0.3"]],
      ["pdfminer-six", ["20260107"]],
      ["pip", ["24.3.1"]],
    ],
  );
});

test("和锁清单逐个相等就没有问题；内置 Python 自带的 pip 不在锁清单里也不算多", () => {
  assert.deepEqual(pythonLibFailures(GOOD, LOCK), []);
});

test("缺一个库、版本不一样、同一个库留着两份、多出锁清单没有的库，各报一条", () => {
  const without = (dir) => GOOD.filter((entry) => entry.path !== metadata(dir).path);
  assert.deepEqual(pythonLibFailures(without("PyYAML-6.0.3"), LOCK), [
    "内置 Python 里没有预装库 pyyaml（锁清单钉的是 6.0.3）",
  ]);
  const older = [...without("python_docx-1.2.0"), metadata("python_docx-1.1.2")];
  assert.deepEqual(pythonLibFailures(older, LOCK), [
    "预装库 python-docx 包里是 1.1.2，锁清单钉的是 1.2.0",
  ]);
  assert.deepEqual(pythonLibFailures([...GOOD, metadata("python_docx-1.1.2")], LOCK), [
    "预装库 python-docx 包里是 1.2.0、1.1.2，锁清单钉的是 1.2.0",
  ]);
  assert.deepEqual(
    pythonLibFailures([...GOOD, metadata("zzz-1"), metadata("reportlab-4.0")], LOCK),
    ["内置 Python 里多出锁清单没有的库：reportlab、zzz"],
  );
});

test("对着仓库里的锁清单：照它装出来的包没有问题，少装一个就报", () => {
  const lock = parseLock(fs.readFileSync(PYTHON_LIBS_LOCK_PATH, "utf-8"));
  const entries = lock.map((entry) =>
    metadata(`${entry.name.replaceAll("-", "_")}-${entry.version}`),
  );
  assert.deepEqual(lockedPythonLibFailures(entries), []);
  assert.equal(lockedPythonLibFailures(entries.slice(1)).length, 1);
});
