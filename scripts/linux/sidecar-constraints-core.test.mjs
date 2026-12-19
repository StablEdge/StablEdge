import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  CONSTRAINTS_FILE,
  DEPS_MODE_ENV,
  DEPS_MODE_FLOAT,
  PIP_CONSTRAINT_ENV,
  compareDeps,
  comparisonFails,
  comparisonLines,
  constraintsPath,
  depsPreflightProblems,
  driftSummaryLine,
  freezeConstraintEnv,
  installedFromPipList,
  parseConstraints,
  renderConstraints,
  resolveDepsMode,
  setAsideBundled,
  setAsideLine,
} from "./sidecar-constraints-core.mjs";

const REPO = path.resolve("/repo");
const REPO_FILE = path.join(REPO, "scripts", "linux", "sidecar-build.constraints.txt");
const COMMITTED_URL = new URL("sidecar-build.constraints.txt", import.meta.url);
const COMMITTED = readFileSync(COMMITTED_URL, "utf8");
const FLOAT_ENV = { [DEPS_MODE_ENV]: DEPS_MODE_FLOAT };
const HEADER = ["# 说明", "# 取自：某一次出包", "# 更新：某天某人"];
const PINS = ["anyio==4.16.0", "typing-extensions==4.16.0", "uvloop==0.23.0"];
const SAMPLE = [...HEADER, ...PINS, ""].join("\n");
const NO_DIFF = { different: [], extra: [], missing: [] };

test("另有把关的组件先拿出来：分发名按 pip 的规则归一后对，不进对照、不进重写，日志里单列一行", () => {
  const installed = installedFromPipList([
    { name: "anyio", version: "4.16.0" },
    { name: "stabledge_mh", version: "0.1.0+443a6f766dfe" },
  ]);
  const { kept, setAside } = setAsideBundled(installed, ["stabledge_mh"]);
  assert.deepEqual(kept, [{ name: "anyio", version: "4.16.0" }]);
  assert.deepEqual(setAside, [{ name: "stabledge-mh", version: "0.1.0+443a6f766dfe" }]);
  assert.deepEqual(compareDeps(kept, parseConstraints("anyio==4.16.0\n").entries), NO_DIFF);
  assert.equal(
    setAsideLine(setAside),
    "辅助程序依赖：另有把关、不和约束对的 1 项：stabledge-mh 0.1.0+443a6f766dfe",
  );
  assert.ok(!renderConstraints([], kept).includes("stabledge-mh"));
  assert.deepEqual(setAsideBundled(installed, []), { kept: installed, setAside: [] });
  assert.equal(setAsideLine([]), null);
});

test("开关的名字和值是定死的：出包步骤文档按这几个字写", () => {
  assert.equal(DEPS_MODE_ENV, "STABLEDGE_LINUX_SIDECAR_DEPS");
  assert.equal(DEPS_MODE_FLOAT, "float");
  assert.equal(PIP_CONSTRAINT_ENV, "PIP_CONSTRAINT");
  assert.equal(CONSTRAINTS_FILE, "scripts/linux/sidecar-build.constraints.txt");
  assert.equal(constraintsPath(REPO), REPO_FILE);
});

test("放开只认 float 这一个值；没给、给空的按约束装；别的值当没给并说一句，不悄悄放开", () => {
  assert.deepEqual(resolveDepsMode({}), { float: false, note: null });
  assert.deepEqual(resolveDepsMode({ [DEPS_MODE_ENV]: "" }), { float: false, note: null });
  assert.deepEqual(resolveDepsMode(FLOAT_ENV), { float: true, note: null });
  for (const value of ["Float", "FLOAT", "1", "true", "float ", "pinned"]) {
    const mode = resolveDepsMode({ [DEPS_MODE_ENV]: value });
    assert.equal(mode.float, false, value);
    assert.match(mode.note, /不认识的值/, value);
    assert.ok(mode.note.includes(`${DEPS_MODE_ENV}=${value}`), value);
  }
});

test("调用方的环境里带着 PIP_CONSTRAINT 就拒绝：它会漏进装随包 Python 库的那一步", () => {
  assert.deepEqual(depsPreflightProblems({ env: {}, repoRoot: REPO }), []);
  assert.deepEqual(depsPreflightProblems({ env: FLOAT_ENV, repoRoot: REPO }), []);
  const carried = { [PIP_CONSTRAINT_ENV]: "/somewhere/constraints.txt" };
  assert.match(depsPreflightProblems({ env: carried, repoRoot: REPO })[0], /去掉它再出包/);
  // 放开也一样拒绝：放开的意思是这一次不带约束，调用方带进来的同样会管到两步。
  const both = { ...carried, ...FLOAT_ENV };
  assert.match(depsPreflightProblems({ env: both, repoRoot: REPO })[0], /去掉它再出包/);
});

test("约束文件的路径里有空白时拒绝（pip 会把变量的值按空白拆开）；放开时不用这个路径，不拦", () => {
  const spaced = path.resolve("/my repo");
  assert.match(depsPreflightProblems({ env: {}, repoRoot: spaced })[0], /路径里有空白/);
  assert.deepEqual(depsPreflightProblems({ env: FLOAT_ENV, repoRoot: spaced }), []);
});

test("给冻结那个子进程的环境：按约束装时是约束文件的绝对路径，放开时什么都不给", () => {
  assert.deepEqual(freezeConstraintEnv(REPO, {}), { [PIP_CONSTRAINT_ENV]: REPO_FILE });
  assert.deepEqual(freezeConstraintEnv(REPO, FLOAT_ENV), {});
  const typo = { [DEPS_MODE_ENV]: "floating" };
  assert.deepEqual(freezeConstraintEnv(REPO, typo), { [PIP_CONSTRAINT_ENV]: REPO_FILE });
});

test("读约束文件：文件头原样留着，名字按 pip 的规则归一，换行是 CRLF 也读得了", () => {
  const { header, entries } = parseConstraints(SAMPLE);
  assert.deepEqual(header, HEADER);
  assert.deepEqual(entries, [
    { name: "anyio", version: "4.16.0" },
    { name: "typing-extensions", version: "4.16.0" },
    { name: "uvloop", version: "0.23.0" },
  ]);
  const odd = "# 头\nTyping_Extensions==4.16.0\nlark.oapi==1.7.2\n";
  assert.deepEqual(parseConstraints(odd), {
    header: ["# 头"],
    entries: [
      { name: "typing-extensions", version: "4.16.0" },
      { name: "lark-oapi", version: "1.7.2" },
    ],
  });
  assert.deepEqual(parseConstraints(SAMPLE.replaceAll("\n", "\r\n")).entries, entries);
});

test("读约束文件：文件头以后的注释和空行报错并指出第几行（重写不会照搬它们）；只有末尾的空行放过", () => {
  const middle = "# 头\nanyio==4.16.0\n# 中间\nuvloop==0.23.0\n";
  assert.throws(() => parseConstraints(middle), /第 3 行是注释：文件头以后只能是/);
  const indented = "# 头\nanyio==4.16.0\n  # 缩进的注释\nuvloop==0.23.0\n";
  assert.throws(() => parseConstraints(indented), /第 3 行是注释/);
  const gap = "# 头\nanyio==4.16.0\n\nuvloop==0.23.0\n";
  assert.throws(() => parseConstraints(gap), /第 3 行是空行：文件头以后只能是/);
  // 文件头断开以后再写的注释不算文件头，重写时同样会丢。
  const split = "# 头\n\n# 第二段\nanyio==4.16.0\n";
  assert.throws(() => parseConstraints(split), /第 2 行是空行/);
  const last = "# 头\nanyio==4.16.0\n# 末尾的注释\n";
  assert.throws(() => parseConstraints(last), /第 3 行是注释/);
  // 末尾多出来的空行不带内容，丢了不算丢：读得了，重写时收成一个换行。
  const { header, entries } = parseConstraints(`${SAMPLE}\n  \n`);
  assert.deepEqual(header, HEADER);
  assert.equal(renderConstraints(header, entries), SAMPLE);
});

test("读约束文件：不是「名字==版本」的行、重复的包、一项都没有，都报错", () => {
  assert.throws(() => parseConstraints("# 头\nanyio>=4\n"), /第 2 行看不懂/);
  const hashed = "# 头\nanyio==4.16.0 --hash=sha256:ab\n";
  assert.throws(() => parseConstraints(hashed), /第 2 行看不懂/);
  assert.throws(() => parseConstraints("# 头\n-r other.txt\n"), /第 2 行看不懂/);
  const twice = "# 头\ntyping_extensions==4.16.0\ntyping-extensions==4.15.0\n";
  assert.throws(() => parseConstraints(twice), /不止一次：typing-extensions/);
  assert.throws(() => parseConstraints("# 只有注释\n"), /一项都没有/);
  assert.throws(() => parseConstraints(""), /一项都没有/);
});

test("pip list 的结果：名字归一、按名字排序，pip 自己不算；缺名字或版本的报错", () => {
  const listed = [
    { name: "uvloop", version: "0.23.0" },
    { name: "pip", version: "25.0.1" },
    { name: "typing_extensions", version: "4.16.0" },
    { name: "PyYAML", version: "6.0.4" },
  ];
  assert.deepEqual(installedFromPipList(listed), [
    { name: "pyyaml", version: "6.0.4" },
    { name: "typing-extensions", version: "4.16.0" },
    { name: "uvloop", version: "0.23.0" },
  ]);
  assert.throws(() => installedFromPipList([]), /没有给出任何包/);
  assert.throws(() => installedFromPipList({ name: "anyio" }), /没有给出任何包/);
  assert.throws(() => installedFromPipList([{ name: "anyio" }]), /缺名字或版本/);
  assert.throws(() => installedFromPipList([{ name: "", version: "1" }]), /缺名字或版本/);
});

test("对照：逐项一致时只有一行，带实际装的项数，不算失败", () => {
  const { entries } = parseConstraints(SAMPLE);
  const diff = compareDeps(entries, entries);
  assert.deepEqual(diff, NO_DIFF);
  const lines = comparisonLines(diff, entries.length);
  assert.deepEqual(lines, ["辅助程序依赖：实际装了 3 项，和约束逐项一致"]);
  assert.equal(comparisonFails(diff, false), false);
});

test("对照：版本不同、约束外、约束里有但没装分三类列出来；只有版本不同算失败，放开时也不算", () => {
  const { entries } = parseConstraints(SAMPLE);
  const installed = [
    { name: "anyio", version: "4.17.0" },
    { name: "newcomer", version: "1.0" },
    { name: "typing-extensions", version: "4.16.0" },
  ];
  const diff = compareDeps(installed, entries);
  assert.deepEqual(diff, {
    different: [{ name: "anyio", wanted: "4.16.0", installed: "4.17.0" }],
    extra: [{ name: "newcomer", version: "1.0" }],
    missing: [{ name: "uvloop", version: "0.23.0" }],
  });
  assert.deepEqual(comparisonLines(diff, installed.length), [
    "辅助程序依赖：实际装了 3 项，和约束不一致的有：",
    "  版本不同：anyio 约束 4.16.0，实际 4.17.0",
    "  约束外（装了但约束里没有）：newcomer 1.0",
    "  约束里有但没装：uvloop 0.23.0",
    "  合计：版本不同 1，约束外 1，约束里有但没装 1",
  ]);
  assert.equal(comparisonFails(diff, false), true);
  assert.equal(comparisonFails(diff, true), false);
  // 别人给 requirements-build.txt 加了依赖、或去掉了一个：列出来，但不卡住出包。
  const drift = { ...diff, different: [] };
  assert.equal(comparisonFails(drift, false), false);
});

test("出包结尾补的一句：约束外、没装的有一项就打，带两个个数；都是 0 不打；版本不同不归它管", () => {
  assert.equal(driftSummaryLine(NO_DIFF), null);
  const onlyDifferent = { ...NO_DIFF, different: [{ name: "anyio", wanted: "1", installed: "2" }] };
  assert.equal(driftSummaryLine(onlyDifferent), null);
  const extra = [
    { name: "newcomer", version: "1.0" },
    { name: "other", version: "2.0" },
  ];
  const missing = [{ name: "uvloop", version: "0.23.0" }];
  const both = driftSummaryLine({ different: [], extra, missing });
  assert.match(both, /^辅助程序依赖和约束清单有出入：约束外 2 项，约束里有但没装 1 项（/);
  assert.match(both, /正式出包这两个数都应为 0/);
  assert.match(driftSummaryLine({ ...NO_DIFF, extra }), /约束外 2 项，约束里有但没装 0 项/);
  assert.match(driftSummaryLine({ ...NO_DIFF, missing }), /约束外 0 项，约束里有但没装 1 项/);
});

test("重写：文件头照搬，清单按名字排序；同一套版本不管什么顺序，写出来逐字节相同", () => {
  const { header, entries } = parseConstraints(SAMPLE);
  assert.equal(renderConstraints(header, entries), SAMPLE);
  assert.equal(renderConstraints(header, [...entries].reverse()), SAMPLE);
  // 写出来的再读、再写，不变。
  const again = parseConstraints(renderConstraints(header, entries));
  assert.equal(renderConstraints(again.header, again.entries), SAMPLE);
});

test("仓库里的约束文件：读得了，文件头有「取自」「更新」两行，内容就是重写会写出来的样子", () => {
  const text = COMMITTED.replaceAll("\r\n", "\n");
  const { header, entries } = parseConstraints(text);
  assert.ok(header.some((line) => line.startsWith("# 取自：")));
  assert.ok(header.some((line) => line.startsWith("# 更新：")));
  assert.equal(renderConstraints(header, entries), text);
  // pip 自己不归约束管，清单里不该有它（有的话重写时会被去掉，每次都多出一行差异）。
  const withPip = [...entries, { name: "pip", version: "1" }];
  assert.deepEqual(installedFromPipList(withPip), entries);
});
