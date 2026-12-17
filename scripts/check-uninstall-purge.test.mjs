import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  LANGUAGE_SAVE_LINE,
  POSTINSTALL_HOOK,
  RULE,
  checkRepo,
  findPurgeViolations,
} from "./check-uninstall-purge.mjs";
import {
  HOOK_ENTRIES,
  TEMPLATE_DEFINES,
  loadSources,
  parseMacros,
  purgeActions,
  readDefines,
  repo,
  resolvePurgePath,
  simulate,
  simulateRepo,
  tokens,
  verifyPurgePath,
} from "./uninstall-purge-nsis.mjs";

const ROAMING = "C:\\Users\\jo\\AppData\\Roaming";
const LOCAL = "C:\\Users\\jo\\AppData\\Local";
const RELEASE = "StablEdge";
const INTERNAL = "StablEdge Internal";
const SS = "ss";

const sources = () =>
  Object.fromEntries(
    Object.entries(loadSources()).map(([key, text]) => [key, text.replace(/\r\n/g, "\n")]),
  );
const defines = () => readDefines(sources().nsh);
const rejected = (base, dir, leaf = "") => resolvePurgePath(base, dir, leaf).path === "";
const rules = (patched) => findPurgeViolations(patched).map((hit) => hit.rule);
const patch = (key, from, to) => {
  const src = sources();
  assert.ok(src[key].includes(from), `fixture text not found in ${key}: ${from}`);
  return { ...src, [key]: src[key].replace(from, to) };
};

// ── 路径校验镜像 ───────────────────────────────────────────────

test("mirror constants come from the nsh defines", () => {
  const values = defines();
  assert.ok(Number(values.STABLEDGE_DRIVE_ROOT_LEN) > 0);
  assert.ok(Number(values.STABLEDGE_UNC_MIN_SEPARATORS) > 0);
  assert.equal(values.STABLEDGE_SNAPSHOT_DIR, SS);
});

test("valid data root and snapshot paths resolve to absolute paths", () => {
  assert.equal(resolvePurgePath(ROAMING, RELEASE).path, `${ROAMING}\\${RELEASE}`);
  assert.equal(resolvePurgePath(LOCAL, RELEASE, SS).path, `${LOCAL}\\${RELEASE}\\${SS}`);
  assert.equal(resolvePurgePath(ROAMING, INTERNAL).path, `${ROAMING}\\${INTERNAL}`);
  assert.equal(resolvePurgePath(LOCAL, INTERNAL, SS).path, `${LOCAL}\\${INTERNAL}\\${SS}`);
  const redirected = "\\\\fs01\\profiles\\jo\\AppData\\Roaming";
  assert.equal(resolvePurgePath(redirected, RELEASE).path, `${redirected}\\${RELEASE}`);
});

test("empty variables are skipped", () => {
  // 与 nsh 一样后写的原因覆盖先写的；只关心「没有路径」。
  assert.equal(resolvePurgePath("", RELEASE).path, "");
  assert.ok(rejected("", RELEASE, SS));
  assert.equal(resolvePurgePath(ROAMING, "").reason, "bad segment");
  assert.ok(rejected(LOCAL, "", SS));
});

test("drive roots, share roots and relative bases are skipped", () => {
  assert.ok(rejected("C:\\", RELEASE));
  assert.ok(rejected("C:", RELEASE));
  assert.ok(rejected("C:\\", RELEASE, SS));
  assert.equal(resolvePurgePath("\\\\fs01\\share", RELEASE).reason, "share root");
  assert.equal(resolvePurgePath("Users\\jo\\AppData", RELEASE).reason, "base not absolute");
  assert.equal(resolvePurgePath(`${ROAMING}\\`, RELEASE).reason, "base ends with separator");
});

test("wildcards are skipped", () => {
  assert.equal(resolvePurgePath("C:\\Users\\*\\AppData\\Roaming", RELEASE).reason, "wildcard");
  assert.ok(rejected(ROAMING, "Stabl?Edge"));
  assert.ok(rejected(ROAMING, "*"));
  assert.ok(rejected(LOCAL, RELEASE, "s*"));
});

test("dot-dot and dot segments are skipped", () => {
  assert.equal(resolvePurgePath("C:\\Users\\jo\\..\\AppData", RELEASE).reason, "dot-dot");
  assert.ok(rejected(ROAMING, ".."));
  assert.ok(rejected(ROAMING, "."));
  assert.ok(rejected(LOCAL, RELEASE, ".."));
});

test("directory names must be a single segment", () => {
  assert.equal(resolvePurgePath(ROAMING, `${RELEASE}\\x`).reason, "separator in segment");
  assert.ok(rejected(ROAMING, "a/b"));
  assert.ok(rejected(ROAMING, "D:x"));
  assert.ok(rejected(LOCAL, RELEASE, "ss\\deep"));
});

test("wrong suffixes do not verify", () => {
  assert.equal(verifyPurgePath(`${ROAMING}\\${RELEASE}`, ROAMING, RELEASE), true);
  assert.equal(verifyPurgePath(`${ROAMING}\\Other`, ROAMING, RELEASE), false);
  assert.equal(verifyPurgePath(`${ROAMING}\\${RELEASE}\\sub`, ROAMING, RELEASE), false);
  assert.equal(verifyPurgePath(`${ROAMING}\\${RELEASE}2`, ROAMING, RELEASE), false);
  assert.equal(verifyPurgePath(`${ROAMING}\\stabledge`, ROAMING, RELEASE), false);
  assert.equal(verifyPurgePath(`${LOCAL}\\${RELEASE}`, ROAMING, RELEASE), false);
  assert.equal(verifyPurgePath(`${LOCAL}\\${RELEASE}\\cache`, LOCAL, RELEASE, SS), false);
});

test("release and internal never match each other", () => {
  assert.equal(verifyPurgePath(`${ROAMING}\\${INTERNAL}`, ROAMING, RELEASE), false);
  assert.equal(verifyPurgePath(`${ROAMING}\\${RELEASE}`, ROAMING, INTERNAL), false);
  assert.equal(verifyPurgePath(`${LOCAL}\\${INTERNAL}\\${SS}`, LOCAL, RELEASE, SS), false);
  assert.equal(verifyPurgePath(`${LOCAL}\\${RELEASE}\\${SS}`, LOCAL, INTERNAL, SS), false);
  assert.notEqual(
    resolvePurgePath(ROAMING, RELEASE).path,
    resolvePurgePath(ROAMING, INTERNAL).path,
  );
  assert.ok(!resolvePurgePath(ROAMING, INTERNAL).path.endsWith(`\\${RELEASE}`));
});

test("the nsh resolve macro carries every check the mirror makes", () => {
  const macros = parseMacros(sources().nsh);
  const body = ["StablEdgeResolvePurgePath", "StablEdgeScanPurgeText"]
    .flatMap((name) => macros.get(name).lines)
    .join("\n");
  for (const token of ['"*"', '"?"', '".."', '"."', "S==", '"\\\\"', '":\\"', "base empty"]) {
    assert.ok(body.includes(token), `missing check ${token}`);
  }
  assert.ok(body.includes("${STABLEDGE_DRIVE_ROOT_LEN}"));
  assert.ok(body.includes("${STABLEDGE_UNC_MIN_SEPARATORS}"));
});

// ── 三种情况的分支模拟 ─────────────────────────────────────────

const UPDATE = { updateMode: true, deleteAppData: false };
const UPDATE_CHECKED = { updateMode: true, deleteAppData: true };
const UNCHECKED = { updateMode: false, deleteAppData: false };
const CHECKED = { updateMode: false, deleteAppData: true };
const SS_TREE = "rmdir-r $LOCALAPPDATA\\${PRODUCTNAME}\\ss";
const LOCAL_DIR = "rmdir $LOCALAPPDATA\\${PRODUCTNAME}";
const DATA_ROOT = "rmdir-r $APPDATA\\${PRODUCTNAME}";
/** 安装目录下的随包 Windows Terminal（含它运行时写的 settings\）。 */
const WT_TREE = "rmdir-r $INSTDIR\\wt";
/** 终端版写给当前用户 Windows Terminal 的 profile fragment（用例见 check-uninstall-purge-wt-fragment.test.mjs）。 */
const WT_FRAGMENT = "rmdir-r $LOCALAPPDATA\\Microsoft\\Windows Terminal\\Fragments\\${PRODUCTNAME}";
const planned = (scenario) => purgeActions(simulateRepo(scenario), defines());
const isPurgeExec = (a) => a.kind === "exec" && a.command.includes("--purge-credentials");
const isGrantsExec = (a) => a.kind === "exec" && a.command.includes("--cleanup-sandbox-grants");
const GRANTS = "cleanup-sandbox-grants";

test("update mode deletes nothing, ss included, even when the checkbox state is set", () => {
  assert.deepEqual(planned(UPDATE), []);
  assert.deepEqual(planned(UPDATE_CHECKED), []);
  const actions = simulateRepo(UPDATE_CHECKED);
  assert.ok(!actions.some((action) => action.kind === "resolve"));
});

// 原用例名「unchecked uninstall revokes sandbox grants and clears only ss」：0.4.6 起另删安装目录下的
// 随包 WT（程序文件，不是应用数据），应用数据仍只清 ss。
test("unchecked uninstall revokes sandbox grants, clears only ss of the app data and drops wt", () => {
  assert.deepEqual(planned(UNCHECKED), [GRANTS, SS_TREE, LOCAL_DIR, WT_TREE, WT_FRAGMENT]);
});

test("checked uninstall revokes sandbox grants, purges credentials, ss and the data root", () => {
  assert.deepEqual(planned(CHECKED), [
    GRANTS,
    "purge-credentials",
    SS_TREE,
    LOCAL_DIR,
    DATA_ROOT,
    WT_TREE,
    WT_FRAGMENT,
  ]);
});

test("bundled terminal removal stays inside the install dir and only outside update mode", () => {
  for (const scenario of [UPDATE, UPDATE_CHECKED]) {
    assert.ok(!planned(scenario).includes(WT_TREE));
  }
  const resolves = simulateRepo(UNCHECKED).filter((a) => a.kind === "resolve");
  const wt = resolves.find((a) => a.base === "$INSTDIR");
  assert.deepEqual(wt, { kind: "resolve", base: "$INSTDIR", dir: "wt", leaf: "" });
  assert.equal(defines().STABLEDGE_BUNDLED_TERMINAL_DIR, "wt");
  const install = "C:\\Users\\jo\\AppData\\Local\\StablEdge";
  assert.equal(resolvePurgePath(install, "wt").path, `${install}\\wt`);
  assert.ok(rejected("C:\\", "wt"));
  assert.ok(rejected("", "wt"));
});

test("sandbox grants are revoked after processes stop and before the data root goes", () => {
  const actions = simulateRepo(CHECKED);
  const stop = actions.findIndex((a) => a.kind === "macro" && a.name === "StopInstallDirProcesses");
  const grants = actions.findIndex(isGrantsExec);
  const purge = actions.findIndex(isPurgeExec);
  assert.ok(stop >= 0 && grants > stop && purge > grants);
  assert.match(actions[grants].command, /\/TIMEOUT=\d+/);
});

test("every deletion is resolved first and runs in the current-user context", () => {
  const actions = simulateRepo(CHECKED);
  const context = actions.findIndex((action) => action.kind === "context");
  assert.equal(actions[context].value, "current");
  actions.forEach((action, index) => {
    if (action.kind !== "rmdir") return;
    assert.equal(action.raw, "$SePurgePath");
    assert.ok(index > context);
    assert.equal(actions[index - 1].kind, "resolve");
  });
});

test("credentials are purged after bundled processes are stopped", () => {
  const actions = simulateRepo(CHECKED);
  const stop = actions.findIndex((a) => a.kind === "macro" && a.name === "StopInstallDirProcesses");
  const purge = actions.findIndex(isPurgeExec);
  assert.ok(stop >= 0 && purge > stop);
});

test("the simulator refuses conditions it does not understand", () => {
  const macros = parseMacros("!macro Probe\n  ${If} $Mystery = 1\n  ${EndIf}\n!macroend");
  assert.throws(() => simulate(macros, ["Probe"], CHECKED), /unsupported condition/);
  assert.equal(HOOK_ENTRIES.length, 2);
});

test("an empty or missing PRODUCTNAME stops the build instead of deleting", () => {
  const src = sources();
  const macros = parseMacros(`${src.nsh}\n${src.hooks}`);
  const own = readDefines(src.nsh);
  const run = (extra) => simulate(macros, HOOK_ENTRIES, CHECKED, { ...extra, ...own });
  assert.throws(() => run({ ...TEMPLATE_DEFINES, PRODUCTNAME: "" }), /PRODUCTNAME is empty/);
  const noProduct = { MAINBINARYNAME: TEMPLATE_DEFINES.MAINBINARYNAME };
  assert.throws(() => run(noProduct), /PRODUCTNAME is not defined/);
});

// ── 卸载页勾选框文案（customLanguageFiles） ──────────────────────

const TAURI_DIR = path.join(repo, "src-tauri");
const nsisConfig = () =>
  JSON.parse(fs.readFileSync(path.join(TAURI_DIR, "tauri.conf.json"), "utf8")).bundle.windows.nsis;
const languageFile = (lang) => path.join(TAURI_DIR, nsisConfig().customLanguageFiles[lang]);
const englishFile = () => languageFile("English");
// tauri.conf.json 的语言名 → 语言文件里 ${LANG_*} 用的 NSIS 常量名。
const NSIS_LANG_IDS = { English: "ENGLISH", SimpChinese: "SIMPCHINESE" };
const DELETE_APP_DATA_WORDS = {
  English: [/chat history/, /knowledge base/],
  SimpChinese: [/聊天记录/, /知识库/],
};
const langStrings = (text) =>
  [...text.matchAll(/^LangString\s+(\w+)\s+\$\{LANG_(\w+)\}\s+"(.*)"\s*$/gm)].map((m) => ({
    name: m[1],
    lang: m[2],
    text: m[3],
  }));
// bundler 读原始字节、写出时统一补 BOM，makensis 以 -INPUTCHARSET UTF8 编译：
// 仓库里的文件必须是合法 UTF-8 且不带 BOM，否则输出文件会出现两个 BOM 或中文乱码。
const readLanguageFile = (lang) => {
  const raw = fs.readFileSync(languageFile(lang));
  assert.notDeepEqual(
    [...raw.subarray(0, 3)],
    [0xef, 0xbb, 0xbf],
    `${lang}: bundler adds its own BOM`,
  );
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  assert.ok(!text.includes("\uFEFF"), `${lang}: stray BOM / U+FEFF`);
  return text;
};

test("every installer language has a language file in the repository", () => {
  // customLanguageFiles 只对 languages 里列出的语言生效；漏配的语言会退回模板原文。
  const nsis = nsisConfig();
  assert.ok(Array.isArray(nsis.languages) && nsis.languages.length > 0);
  // 系统界面语言一个都对不上时 NSIS 用第一个加载的语言，English 必须在首位兜底。
  assert.equal(nsis.languages[0], "English");
  assert.ok(nsis.languages.includes("SimpChinese"));
  assert.equal(new Set(nsis.languages).size, nsis.languages.length, "duplicate language");
  const files = nsis.customLanguageFiles ?? {};
  for (const lang of nsis.languages) {
    assert.ok(files[lang], `${lang} has no customLanguageFiles entry`);
    assert.ok(fs.existsSync(path.join(TAURI_DIR, files[lang])), files[lang]);
    assert.ok(
      NSIS_LANG_IDS[lang],
      `${lang}: add its LANG_* constant and checkbox words to the test`,
    );
  }
  for (const lang of Object.keys(files)) assert.ok(nsis.languages.includes(lang), lang);
  // bundler 按文件名把语言文件复制进同一个输出目录，重名会互相覆盖。
  const baseNames = Object.values(files).map((file) => path.basename(file).toLowerCase());
  assert.equal(new Set(baseNames).size, baseNames.length, "language files share a file name");
});

test("the English delete-app-data checkbox names chat history and the knowledge base", () => {
  const raw = fs.readFileSync(englishFile());
  assert.notDeepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], "bundler adds its own BOM");
  const strings = langStrings(raw.toString("utf8"));
  const names = strings.map((s) => s.name);
  assert.equal(new Set(names).size, names.length, "duplicate LangString");
  assert.ok(strings.every((s) => s.lang === "ENGLISH"));
  const label = strings.find((s) => s.name === "deleteAppData")?.text ?? "";
  assert.match(label, /chat history/);
  assert.match(label, /knowledge base/);
});

test("every language file is BOM-less UTF-8 with its own LANG constant and the checkbox words", () => {
  for (const lang of nsisConfig().languages) {
    const text = readLanguageFile(lang);
    const strings = langStrings(text);
    // 写法不合正则的 LangString 会被上面漏掉，按行数再对一遍。
    const lines = text.split(/\r?\n/).filter((line) => /^\s*LangString\b/.test(line));
    assert.equal(strings.length, lines.length, `${lang}: unparsed LangString line`);
    const names = strings.map((s) => s.name);
    assert.equal(new Set(names).size, names.length, `${lang}: duplicate LangString`);
    assert.ok(
      strings.every((s) => s.lang === NSIS_LANG_IDS[lang]),
      `${lang}: every LangString must use \${LANG_${NSIS_LANG_IDS[lang]}}`,
    );
    const label = strings.find((s) => s.name === "deleteAppData")?.text ?? "";
    for (const word of DELETE_APP_DATA_WORDS[lang]) {
      assert.match(label, word, `${lang} deleteAppData`);
    }
  }
});

test("the Chinese checkbox text names chat history and the knowledge base", () => {
  const strings = langStrings(readLanguageFile("SimpChinese"));
  assert.ok(strings.length > 0 && strings.every((s) => s.lang === "SIMPCHINESE"));
  const label = strings.find((s) => s.name === "deleteAppData")?.text ?? "";
  assert.match(label, /聊天记录/);
  assert.match(label, /知识库/);
});

test("all language files define exactly the same LangString keys", () => {
  // 整份替换模板文件：某个语言缺一条，该语言下对应文案就是空的。
  const [first, ...rest] = nsisConfig().languages;
  const keys = (lang) =>
    langStrings(readLanguageFile(lang))
      .map((s) => s.name)
      .sort();
  const expected = keys(first);
  assert.ok(expected.includes("deleteAppData"));
  for (const lang of rest) assert.deepEqual(keys(lang), expected, `${lang} vs ${first}`);
});

test("the copied language file follows the locked tauri CLI", () => {
  // 整份替换模板文件：CLI 升级后模板可能增删语言串，必须按新版重新复制。
  const header = fs.readFileSync(englishFile(), "utf8");
  const copied = /@tauri-apps\/cli (\d+\.\d+\.\d+)/.exec(header)?.[1];
  const lock = JSON.parse(fs.readFileSync(path.join(repo, "package-lock.json"), "utf8"));
  const locked = lock.packages["node_modules/@tauri-apps/cli"]?.version;
  assert.equal(copied, locked, "re-copy English.nsh from the new bundler, keep only deleteAppData");
  for (const lang of nsisConfig().languages) {
    const version = /@tauri-apps\/cli (\d+\.\d+\.\d+)/.exec(readLanguageFile(lang))?.[1];
    assert.equal(
      version,
      locked,
      `re-copy ${lang}.nsh from the new bundler, keep only deleteAppData`,
    );
  }
});

// ── 安装语言补记（A1） ─────────────────────────────────────────

// Tauri 模板（@tauri-apps/cli 锁定版本的 installer.nsi）里卸载器读语言的位置。
const TEMPLATE_LANGDLL = {
  MUI_LANGDLL_REGISTRY_ROOT: "HKCU",
  MUI_LANGDLL_REGISTRY_KEY: "${MANUPRODUCTKEY}",
  MUI_LANGDLL_REGISTRY_VALUENAME: "Installer Language",
};
const postInstall = () => parseMacros(sources().hooks).get(POSTINSTALL_HOOK)?.lines ?? [];

test("a silent install records the installer language the uninstaller reads", () => {
  const lines = postInstall();
  assert.equal(lines[0], LANGUAGE_SAVE_LINE, "the language write must come first, unconditionally");
  const [verb, root, key, value, data] = tokens(LANGUAGE_SAVE_LINE);
  assert.equal(verb, "WriteRegStr");
  assert.equal(data, "$LANGUAGE");
  // 只经模板的 define 引用位置，展开后正是 HKCU\${MANUPRODUCTKEY}\Installer Language。
  const expand = (text) => text.replace(/^\$\{(\w+)\}$/, (_, name) => TEMPLATE_LANGDLL[name]);
  assert.deepEqual(
    [expand(root), expand(key), expand(value)],
    ["HKCU", "${MANUPRODUCTKEY}", "Installer Language"],
  );
});

test("the language write is the only registry write in the install hook", () => {
  const writes = postInstall().filter((line) => /^(WriteReg|DeleteReg)/i.test(line));
  assert.deepEqual(writes, [LANGUAGE_SAVE_LINE]);
});

test("a missing language write is reported", () => {
  const dropped = patch("hooks", `  ${LANGUAGE_SAVE_LINE}\n`, "");
  assert.ok(rules(dropped).includes(RULE.LANGUAGE_NOT_SAVED));
  const noHook = patch("hooks", `!macro ${POSTINSTALL_HOOK}\n`, "!macro StablEdgeUnused\n");
  assert.ok(rules(noHook).includes(RULE.LANGUAGE_NOT_SAVED));
});

test("a language write behind a condition is reported", () => {
  for (const guard of ["${IfNot} ${Silent}", "IfSilent 0 +2", "${If} $UpdateMode = 1"]) {
    const gated = patch(
      "hooks",
      `  ${LANGUAGE_SAVE_LINE}\n`,
      `  ${guard}\n  ${LANGUAGE_SAVE_LINE}\n`,
    );
    assert.ok(rules(gated).includes(RULE.LANGUAGE_NOT_SAVED), guard);
  }
});

test("a language write to another location is reported", () => {
  const literal = LANGUAGE_SAVE_LINE.replace(
    '"${MUI_LANGDLL_REGISTRY_KEY}"',
    '"Software\\StablEdge\\StablEdge"',
  );
  const moved = patch("hooks", LANGUAGE_SAVE_LINE, literal);
  assert.ok(rules(moved).includes(RULE.LANGUAGE_NOT_SAVED));
});

test("template registry symbols used at file top level are reported", () => {
  const topLevel = patch(
    "hooks",
    `!macro ${POSTINSTALL_HOOK}\n`,
    `!define SE_LANG_KEY "\${MUI_LANGDLL_REGISTRY_KEY}"\n!macro ${POSTINSTALL_HOOK}\n`,
  );
  assert.ok(rules(topLevel).includes(RULE.TEMPLATE_ORDER));
});

// ── 静态规则 ───────────────────────────────────────────────────

test("the repository passes", () => {
  assert.deepEqual(checkRepo(), []);
});

test("an RMDir on a raw APPDATA path is reported", () => {
  const raw = patch(
    "hooks",
    "  !insertmacro StablEdgePostUninstallPurge\n",
    '  !insertmacro StablEdgePostUninstallPurge\n  RMDir /r "$APPDATA\\${PRODUCTNAME}"\n',
  );
  assert.ok(rules(raw).includes(RULE.RMDIR_UNVALIDATED));
});

test("a hard-coded product directory is reported", () => {
  const literal = patch("nsh", '"$APPDATA" "${PRODUCTNAME}" ""', '"$APPDATA" "StablEdge" ""');
  assert.ok(rules(literal).includes(RULE.HARDCODED_DIR));
  const otherBase = patch(
    "nsh",
    '"$APPDATA" "${PRODUCTNAME}" ""',
    '"$PROFILE" "${PRODUCTNAME}" ""',
  );
  assert.ok(rules(otherBase).includes(RULE.HARDCODED_DIR));
});

test("a deletion without the resolve macro is reported", () => {
  const unresolved = patch(
    "nsh",
    '  !insertmacro StablEdgeResolvePurgePath "${BASE}" "${DIR}" ""\n',
    "",
  );
  assert.ok(rules(unresolved).includes(RULE.RMDIR_UNGUARDED));
});

test("cleanup macros must check update mode first", () => {
  const reordered = patch(
    "nsh",
    '  ${If} $UpdateMode = 1\n    DetailPrint "StablEdge: update mode, app data kept"',
    '  ${If} $DeleteAppDataCheckboxState = 1\n    DetailPrint "StablEdge: update mode, app data kept"',
  );
  assert.ok(rules(reordered).includes(RULE.UPDATE_NOT_FIRST));
  const credentials = patch(
    "nsh",
    '  ${If} $UpdateMode = 1\n    DetailPrint "StablEdge: update mode, credentials kept"',
    '  ${If} $DeleteAppDataCheckboxState = 1\n    DetailPrint "StablEdge: update mode, credentials kept"',
  );
  assert.ok(rules(credentials).includes(RULE.UPDATE_NOT_FIRST));
  const grants = patch(
    "nsh",
    '  ${If} $UpdateMode = 1\n    DetailPrint "StablEdge: update mode, sandbox grants kept"',
    '  ${If} $DeleteAppDataCheckboxState = 1\n    DetailPrint "StablEdge: update mode, sandbox grants kept"',
  );
  assert.ok(rules(grants).includes(RULE.UPDATE_NOT_FIRST));
});

test("template symbols used at file top level are reported", () => {
  // Tauri 模板先 include 钩子、后 !define PRODUCTNAME：顶层的守卫永远拿不到真值。
  const topLevel = patch(
    "nsh",
    "!include LogicLib.nsh\n",
    '!include LogicLib.nsh\n!if "${PRODUCTNAME}" == ""\n  !error "empty"\n!endif\n',
  );
  assert.ok(rules(topLevel).includes(RULE.TEMPLATE_ORDER));
});

test("hook wiring, constants and the main entry are checked", () => {
  const unwired = patch("hooks", "  !insertmacro StablEdgePurgeCredentials\n", "");
  assert.ok(rules(unwired).includes(RULE.HOOK_WIRING));
  const drift = patch("uninstallRs", '"--purge-credentials";', '"--purge";');
  assert.ok(rules(drift).includes(RULE.CONSTANT_DRIFT));
  const grantsDrift = patch("uninstallRs", '"--cleanup-sandbox-grants";', '"--cleanup";');
  assert.ok(rules(grantsDrift).includes(RULE.CONSTANT_DRIFT));
  const grantsUnwired = patch("hooks", "  !insertmacro StablEdgeCleanupSandboxGrants\n", "");
  assert.ok(rules(grantsUnwired).includes(RULE.HOOK_WIRING));
  const wtUnwired = patch("hooks", "  !insertmacro StablEdgeRemoveBundledTerminal\n", "");
  assert.ok(rules(wtUnwired).includes(RULE.HOOK_WIRING));
  const wtUngated = patch(
    "nsh",
    '  ${If} $UpdateMode = 1\n    DetailPrint "StablEdge: update mode, bundled terminal kept"',
    '  ${If} $DeleteAppDataCheckboxState = 1\n    DetailPrint "StablEdge: update mode, bundled terminal kept"',
  );
  assert.ok(rules(wtUngated).includes(RULE.UPDATE_NOT_FIRST));
  const grantsLate = {
    ...grantsUnwired,
    hooks: grantsUnwired.hooks.replace(
      "  !insertmacro StablEdgePurgeCredentials\n",
      "  !insertmacro StablEdgePurgeCredentials\n  !insertmacro StablEdgeCleanupSandboxGrants\n",
    ),
  };
  assert.ok(rules(grantsLate).includes(RULE.HOOK_WIRING));
  const noGrantsArm = patch(
    "mainRs",
    "Some(agent_desktop::uninstall::CLEANUP_SANDBOX_GRANTS_ARG)",
    'Some("y")',
  );
  assert.ok(rules(noGrantsArm).includes(RULE.MAIN_DISPATCH));
  const noArm = patch(
    "mainRs",
    "Some(agent_desktop::uninstall::PURGE_CREDENTIALS_ARG)",
    'Some("x")',
  );
  assert.ok(rules(noArm).includes(RULE.MAIN_DISPATCH));
  const heavy = patch(
    "uninstallRs",
    "pub fn purge_credentials() -> i32 {",
    "pub fn purge_credentials() -> i32 {\n    tauri::Builder::default();",
  );
  assert.ok(rules(heavy).includes(RULE.MAIN_DISPATCH));
});
