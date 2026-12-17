// 卸载时清理终端版 stabledge-tui 写给当前用户 Windows Terminal 的 profile fragment 目录
// `$LOCALAPPDATA\Microsoft\Windows Terminal\Fragments\${PRODUCTNAME}`（uninstall-purge.nsh 的
// StablEdgeRemoveWtFragment）。其余卸载清理用例在 check-uninstall-purge.test.mjs。
import assert from "node:assert/strict";
import test from "node:test";

import {
  RULE,
  RESOLVE_CALLS,
  WT_FRAGMENTS_BASE,
  WT_FRAGMENTS_BASE_ARG,
  checkRepo,
  findPurgeViolations,
} from "./check-uninstall-purge.mjs";
import {
  loadSources,
  parseMacros,
  purgeActions,
  readDefines,
  resolvePurgePath,
  simulateRepo,
} from "./uninstall-purge-nsis.mjs";

const MACRO = "StablEdgeRemoveWtFragment";
const RESOLVE_LINE = `"${WT_FRAGMENTS_BASE_ARG}" "\${PRODUCTNAME}" ""`;
const UPDATE_LINE =
  '  ${If} $UpdateMode = 1\n    DetailPrint "StablEdge: update mode, terminal profile';
const FRAGMENT = `rmdir-r ${WT_FRAGMENTS_BASE}\\\${PRODUCTNAME}`;
const UPDATE = { updateMode: true, deleteAppData: false };
const UPDATE_CHECKED = { updateMode: true, deleteAppData: true };
const UNCHECKED = { updateMode: false, deleteAppData: false };
const CHECKED = { updateMode: false, deleteAppData: true };

const sources = () =>
  Object.fromEntries(
    Object.entries(loadSources()).map(([key, text]) => [key, text.replace(/\r\n/g, "\n")]),
  );
const rules = (patched) => findPurgeViolations(patched).map((hit) => hit.rule);
const patch = (key, from, to) => {
  const src = sources();
  assert.ok(src[key].includes(from), `fixture text not found in ${key}: ${from}`);
  return { ...src, [key]: src[key].replace(from, to) };
};
const planned = (scenario) => purgeActions(simulateRepo(scenario), readDefines(sources().nsh));

test("the wt fragment macro passes the purge checks", () => {
  assert.deepEqual(checkRepo(), []);
  assert.equal(readDefines(sources().nsh).STABLEDGE_WT_FRAGMENTS_BASE, WT_FRAGMENTS_BASE);
  assert.deepEqual(RESOLVE_CALLS[MACRO], [WT_FRAGMENTS_BASE_ARG, "${PRODUCTNAME}", ""]);
  const lines = parseMacros(sources().nsh).get(MACRO).lines;
  assert.equal(lines[0], "${If} $UpdateMode = 1");
  const context = lines.indexOf("SetShellVarContext current");
  const resolve = lines.findIndex((line) => line.endsWith(RESOLVE_LINE));
  assert.ok(context > 0 && resolve > context, "current-user context before resolving");
});

test("a hard-coded product dir in the wt fragment macro is reported", () => {
  const literal = patch("nsh", RESOLVE_LINE, `"${WT_FRAGMENTS_BASE_ARG}" "StablEdge" ""`);
  assert.ok(rules(literal).includes(RULE.HARDCODED_DIR));
  // 只放行「fragment 基目录常量 + ${PRODUCTNAME}」这一个组合。
  const otherBase = patch("nsh", RESOLVE_LINE, '"$LOCALAPPDATA" "${PRODUCTNAME}" ""');
  assert.ok(rules(otherBase).includes(RULE.HARDCODED_DIR));
  const leaf = patch("nsh", RESOLVE_LINE, `"${WT_FRAGMENTS_BASE_ARG}" "\${PRODUCTNAME}" "x"`);
  assert.ok(rules(leaf).includes(RULE.HARDCODED_DIR));
  const widened = patch("nsh", `"${WT_FRAGMENTS_BASE}"`, '"$LOCALAPPDATA"');
  assert.ok(rules(widened).includes(RULE.CONSTANT_DRIFT));
});

test("the wt fragment macro must check update mode first", () => {
  const ungated = patch(
    "nsh",
    UPDATE_LINE,
    UPDATE_LINE.replace("$UpdateMode = 1", "$DeleteAppDataCheckboxState = 1"),
  );
  assert.ok(rules(ungated).includes(RULE.UPDATE_NOT_FIRST));
});

test("POSTUNINSTALL without the wt fragment macro is reported", () => {
  const unwired = patch("hooks", `  !insertmacro ${MACRO}\n`, "");
  assert.ok(rules(unwired).includes(RULE.HOOK_WIRING));
});

test("the wt fragment is kept on update and removed on every other uninstall", () => {
  for (const scenario of [UPDATE, UPDATE_CHECKED]) {
    assert.ok(!planned(scenario).includes(FRAGMENT));
  }
  // 与「删除应用数据」勾选无关：勾没勾都删，而且只删一次。
  for (const scenario of [UNCHECKED, CHECKED]) {
    assert.equal(planned(scenario).filter((item) => item === FRAGMENT).length, 1);
    const actions = simulateRepo(scenario);
    const resolve = actions.findIndex((a) => a.kind === "resolve" && a.base === WT_FRAGMENTS_BASE);
    assert.deepEqual(actions[resolve], {
      kind: "resolve",
      base: WT_FRAGMENTS_BASE,
      dir: "${PRODUCTNAME}",
      leaf: "",
    });
    assert.deepEqual(actions[resolve - 1], { kind: "context", value: "current" });
    assert.equal(actions[resolve + 1].kind, "rmdir");
  }
});

test("the fragment base resolves for both products and never crosses them", () => {
  const base = "C:\\Users\\jo\\AppData\\Local\\Microsoft\\Windows Terminal\\Fragments";
  assert.equal(WT_FRAGMENTS_BASE.replace("$LOCALAPPDATA", "C:\\Users\\jo\\AppData\\Local"), base);
  assert.equal(resolvePurgePath(base, "StablEdge").path, `${base}\\StablEdge`);
  assert.equal(resolvePurgePath(base, "StablEdge Internal").path, `${base}\\StablEdge Internal`);
  assert.notEqual(resolvePurgePath(base, "StablEdge").path, `${base}\\StablEdge Internal`);
  // $LOCALAPPDATA 取不到时基目录不是绝对路径，跳过。
  const empty = WT_FRAGMENTS_BASE.replace("$LOCALAPPDATA", "");
  assert.equal(resolvePurgePath(empty, "StablEdge").reason, "base not absolute");
});
