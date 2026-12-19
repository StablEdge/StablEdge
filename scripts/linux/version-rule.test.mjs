import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { VERSION_GATE_DOC, requiredRelease } from "./apply-revision.mjs";
import { PACKAGE_REVISION_FILE, PACKAGE_VERSION_FILE } from "./package-constants.mjs";
import {
  REVISION_MAX,
  VERSION_CASES_FILE,
  debVersionProblem,
  releaseVersionProblems,
  revisionProblem,
  versionProblem,
} from "./version-rule.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const COLUMN_SEPARATOR = "\t";
const COMMENT_MARK = "#";
const COLUMN_COUNT = 3;
/** 用例文件第三栏的四种期望结果；打包只看第二栏，前两种放行，第三种拦下，第四种不归打包管。 */
const EXPECT = {
  OK: "ok",
  NOT_NEWER: "not_newer",
  BAD_PACKAGE: "bad_package",
  BAD_INSTALLED: "bad_installed",
};
/** 文件要是读歪了（比如制表符被编辑器换成空格），用例会一条不剩地被跳过；用下限防住。 */
const MIN_ALLOWED_CASES = 15;
const MIN_REFUSED_CASES = 35;
/** 出包开头、包检查、登记发布之前：这三个脚本的版本和修订号都得从同一个入口拿。 */
const GUARDED_SCRIPTS = ["build-packages.mjs", "check-package.mjs", "register-release.mjs"];
const SHARED_ENTRY = "requiredRelease(REPO_ROOT";

function sharedCases() {
  const text = fs.readFileSync(path.join(REPO_ROOT, VERSION_CASES_FILE), "utf-8");
  assert.ok(
    !text.includes("\r"),
    "用例文件的行尾必须是 LF：行尾多一个回车，每条用例都会变成别的用例",
  );
  return text
    .split("\n")
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => line !== "" && !line.startsWith(COMMENT_MARK))
    .map(({ line, number }) => {
      const columns = line.split(COLUMN_SEPARATOR);
      assert.equal(columns.length, COLUMN_COUNT, `第 ${number} 行不是三栏`);
      const [installed, candidate, expected] = columns;
      assert.ok(Object.values(EXPECT).includes(expected), `第 ${number} 行的期望结果不认识`);
      return { installed, candidate, expected, number };
    });
}

test("和更新安装小程序共用的用例：要装的版本该放行的都放行，不合格式的都拦下", () => {
  const cases = sharedCases();
  const allowed = cases.filter(({ expected }) => [EXPECT.OK, EXPECT.NOT_NEWER].includes(expected));
  const refused = cases.filter(({ expected }) => expected === EXPECT.BAD_PACKAGE);
  assert.ok(allowed.length >= MIN_ALLOWED_CASES, `该放行的用例只读到 ${allowed.length} 条`);
  assert.ok(refused.length >= MIN_REFUSED_CASES, `该拦下的用例只读到 ${refused.length} 条`);
  for (const { candidate, number } of allowed) {
    assert.equal(debVersionProblem(candidate), null, `第 ${number} 行 "${candidate}" 应该放行`);
  }
  for (const { candidate, number } of refused) {
    assert.notEqual(debVersionProblem(candidate), null, `第 ${number} 行 "${candidate}" 应该拦下`);
  }
});

test("版本号、修订号分开查：出包时两样是分开来的（package.json 和修订号文件）", () => {
  assert.deepEqual(releaseVersionProblems("0.4.5", "1"), []);
  assert.deepEqual(releaseVersionProblems("10.0.12", String(REVISION_MAX)), []);
  assert.equal(releaseVersionProblems("0.4.5-beta.1", "0").length, 2);
  for (const version of ["0.4.5-beta.1", "0.4.5+1", "0.4.5~rc1", "0.4", "0.4.5.6", "0.04.5"]) {
    assert.match(versionProblem(version), /不是三段数字/, version);
  }
  for (const version of [" 0.4.5", "0.4.5\n", "０.4.5", "1000000000.0.0", "", undefined, 45]) {
    assert.match(versionProblem(version), /不是三段数字/, String(version));
  }
  for (const revision of ["0", "02", "-1", "+2", "2.fc44", "1 ", String(REVISION_MAX + 1), "", 2]) {
    assert.match(revisionProblem(revision), /不是 1～2147483647 的整数/, String(revision));
  }
});

test("拦的入口：版本取 package.json 或另给，修订号取文件；哪样不合规则都不往下走", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-version-rule-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (version, revision) => {
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version }));
    const file = path.join(root, PACKAGE_REVISION_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${revision}\n`);
  };
  fs.mkdirSync(path.dirname(path.join(root, PACKAGE_VERSION_FILE)), { recursive: true });
  fs.writeFileSync(path.join(root, PACKAGE_VERSION_FILE), "0.4.5\n");
  write("0.4.5", "3");
  assert.deepEqual(requiredRelease(root), { version: "0.4.5", revision: "3" });
  assert.deepEqual(requiredRelease(root, "0.4.6"), { version: "0.4.6", revision: "3" });
  assert.throws(
    () => requiredRelease(root, "0.4.6-rc.1"),
    /给的版本号 "0\.4\.6-rc\.1" 不是三段数字/,
  );
  write("0.4.6-beta.1", "3");
  assert.throws(
    () => requiredRelease(root),
    /package\.json 里的版本号 "0\.4\.6-beta\.1" 不是三段数字.*只加修订号/,
  );
  write("0.4.5", String(REVISION_MAX + 1));
  assert.throws(() => requiredRelease(root), /应为一个正整数/);
  fs.rmSync(path.join(root, PACKAGE_REVISION_FILE));
  assert.throws(() => requiredRelease(root), /没有修订号文件/);
});

test("版本号的闸：package.json 和版本号文件不一致、文件不在、写法不对都不往下走", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-version-gate-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const lockFile = path.join(root, PACKAGE_VERSION_FILE);
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(path.join(root, PACKAGE_REVISION_FILE), "1\n");
  const write = (version, locked) => {
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version }));
    fs.writeFileSync(lockFile, locked);
  };

  write("0.4.5", "0.4.5\n");
  assert.deepEqual(requiredRelease(root), { version: "0.4.5", revision: "1" });

  // 合并主分支把 package.json 升到了 0.4.6，版本号文件还是 0.4.5：两个号都要报出来，并说怎么办。
  write("0.4.6", "0.4.5\n");
  assert.throws(
    () => requiredRelease(root),
    /package\.json 里的版本号是 "0\.4\.6"，.*package-version 登记的是 0\.4\.5，两个不一致.*合并主分支.*git revert.*不要手改 package\.json.*修订号.*归 1.*docs\/更新服务器上传说明-Linux\.md/,
  );
  // 报错里指过去的那份说明得真在仓库里，文档改名时这里会红。
  assert.ok(fs.existsSync(path.join(REPO_ROOT, VERSION_GATE_DOC)), VERSION_GATE_DOC);
  // 另给版本（包检查的 --version）绕不过去：闸看的是仓库本身。
  assert.throws(() => requiredRelease(root, "0.4.5"), /两个不一致/);
  // 换号的正路：改版本号文件。
  write("0.4.6", "0.4.6\n");
  assert.deepEqual(requiredRelease(root), { version: "0.4.6", revision: "1" });

  for (const locked of ["0.4", "0.4.6.1", "0.04.6", "v0.4.6", "0.4.6-1", "0.4.6\n0.4.5\n", ""]) {
    write("0.4.6", locked);
    assert.throws(
      () => requiredRelease(root),
      /package-version 的内容是 .*应为一行三段数字的版本号/,
      JSON.stringify(locked),
    );
  }

  fs.rmSync(lockFile);
  assert.throws(() => requiredRelease(root), /没有版本号文件 src-tauri\/linux\/package-version/);
  assert.throws(() => requiredRelease(root, "0.4.6"), /没有版本号文件/);
});

test("仓库里登记的版本号和 package.json 现在是一致的：不一致时这条先红，不用等到出包", () => {
  const { version } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf-8"));
  assert.equal(requiredRelease(REPO_ROOT).version, version);
});

test("三处拦的是同一条：出包、包检查、登记发布都从同一个入口拿版本和修订号", () => {
  for (const script of GUARDED_SCRIPTS) {
    const source = fs.readFileSync(path.join(HERE, script), "utf-8");
    assert.ok(source.includes(SHARED_ENTRY), `${script} 没有经 ${SHARED_ENTRY}…) 拿版本`);
  }
});
