import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import {
  DEB_ALSA_DEPEND,
  ENTRY_TYPE,
  HOOK_PAYLOAD_FILES,
  INSTALL_PREFIX,
  PKG_KIND,
  REGISTERED_HOOKS,
  REQUIRED_DEPENDS,
  RPM_HOOK_TAGS,
  RPM_INFO_SEP,
  SHARED_PACKAGE_FILES,
  SOURCE_LAYOUT_DIR,
} from "./package-constants.mjs";
import { checkEntries, checkMetadata, dependencyClauses } from "./package-core.mjs";
import {
  debHookNames,
  hookExitFailures,
  hookFailures,
  rpmHookQuery,
  rpmHooks,
} from "./package-hooks.mjs";
import { GENERATED_DOC_DIR } from "./linux-product-table.mjs";

const VERSION = "0.4.5";
const REPO_ROOT_URL = new URL("../../", import.meta.url);
/** 打包配置里的路径相对这个目录，登记表里的相对仓库根。 */
const TAURI_DIR = "src-tauri";
const LINUX_CONFIG_URL = new URL(`${TAURI_DIR}/tauri.linux.conf.json`, REPO_ROOT_URL);
const RUNTIME_BIN_URL = new URL(`${TAURI_DIR}/src/runtime_bin.rs`, REPO_ROOT_URL);
/** 打包配置里 Linux 版随包程序的来源目录（相对 src-tauri）。 */
const LINUX_RESOURCE_SOURCE = `resources/${SOURCE_LAYOUT_DIR}/`;
/** 打包配置里指定安装脚本的四个配置项 → 它在 deb 控制区里的名字。 */
const DEB_SCRIPT_KEYS = {
  preInstallScript: "preinst",
  postInstallScript: "postinst",
  preRemoveScript: "prerm",
  postRemoveScript: "postrm",
};
/** 同样四个配置项 → 它在 rpm 里的标签。 */
const RPM_SCRIPT_KEYS = {
  preInstallScript: "PREIN",
  postInstallScript: "POSTIN",
  preRemoveScript: "PREUN",
  postRemoveScript: "POSTUN",
};
const POSTINST = "#!/bin/sh\nset -e\napparmor_parser -r /etc/apparmor.d/stabledge-sandbox\n";

function assertOneFailure(failures, pattern) {
  assert.equal(failures.length, 1, failures.join(" | "));
  assert.match(failures[0], pattern);
}

function rpmHookOutput(scripts) {
  return RPM_HOOK_TAGS.map((tag) => scripts[tag] ?? "").join(RPM_INFO_SEP);
}

test("deb 控制区：control、md5sums 不算，其余成员名都列出来，带不带 ./ 都认", () => {
  // 11-20 的包控制区只有这两个成员，名字不带前缀。
  assert.deepEqual(debHookNames("control\nmd5sums\n"), []);
  assert.deepEqual(debHookNames("./\n./control\n./md5sums\n./postinst\n./conffiles\n"), [
    "postinst",
    "conffiles",
  ]);
});

test("rpm 脚本查询：每个标签一段，只留有内容的；段数对不上直接报错", () => {
  assert.equal(rpmHookQuery().split(RPM_INFO_SEP).length, RPM_HOOK_TAGS.length);
  assert.match(rpmHookQuery(), /^\[%\{PREIN\}\]/);
  // 11-20 的包：十段全空。
  assert.deepEqual(rpmHooks(rpmHookOutput({})), {});
  assert.deepEqual(rpmHooks(rpmHookOutput({ POSTIN: POSTINST, TRIGGERSCRIPTS: "\n" })), {
    POSTIN: POSTINST,
  });
  assert.throws(() => rpmHooks("error: open of x.rpm failed"), /看不懂/);
});

test("安装脚本：没登记的、登记了却没带的、内容对不上的各自报错；一致时放行，结尾空白不计", () => {
  assert.deepEqual(hookFailures({}, {}), []);
  assertOneFailure(
    hookFailures({ postinst: POSTINST, triggers: "x" }, {}),
    /没登记.*postinst, triggers/,
  );
  assertOneFailure(hookFailures({}, { postinst: POSTINST }), /缺登记过的安装脚本：postinst/);
  assertOneFailure(
    hookFailures({ postinst: `${POSTINST}echo extra\n` }, { postinst: POSTINST }),
    /postinst 的内容和仓库里登记的源文件不一致/,
  );
  assert.deepEqual(hookFailures({ postinst: POSTINST.trimEnd() }, { postinst: POSTINST }), []);
});

test("登记表：deb 带 postinst、postrm，rpm 只带卸载后脚本；登记的源文件都在仓库里，脚本是 sh 写的", () => {
  assert.deepEqual(Object.keys(REGISTERED_HOOKS).sort(), Object.values(PKG_KIND).sort());
  assert.deepEqual(Object.keys(HOOK_PAYLOAD_FILES).sort(), Object.values(PKG_KIND).sort());
  assert.deepEqual(Object.keys(REGISTERED_HOOKS[PKG_KIND.DEB]).sort(), ["postinst", "postrm"]);
  assert.deepEqual(Object.keys(REGISTERED_HOOKS[PKG_KIND.RPM]), ["POSTUN"]);
  for (const tag of Object.keys(REGISTERED_HOOKS[PKG_KIND.RPM])) {
    assert.ok(RPM_HOOK_TAGS.includes(tag), `rpm 登记了查询不到的标签 ${tag}`);
  }
  const sources = Object.values(REGISTERED_HOOKS).flatMap((hooks) => Object.values(hooks));
  for (const source of sources) {
    // dpkg 直接执行这个文件：首行不是解释器、或者带着 Windows 换行，装包就会失败。rpm 把正文交给
    // /bin/sh，首行只是注释，但带着 Windows 换行一样会坏，按同一条规矩查。
    const body = readFileSync(new URL(source, REPO_ROOT_URL), "utf8");
    assert.match(body, /^#!\/bin\/sh\n/, source);
    assert.ok(!body.includes("\r"), `${source} 带着 Windows 换行`);
  }
  for (const files of Object.values(HOOK_PAYLOAD_FILES)) {
    for (const source of Object.values(files)) {
      assert.ok(existsSync(new URL(source, REPO_ROOT_URL)), `登记的源文件不在：${source}`);
    }
  }
});

test("安装脚本只能以 0 退出：登记的三份都合格；开出错即退、带别的退出码、exec 别的程序、末尾不是 exit 0 各自报错", () => {
  const sources = Object.values(REGISTERED_HOOKS).flatMap((hooks) => Object.entries(hooks));
  assert.equal(sources.length, 3);
  for (const [name, source] of sources) {
    const body = readFileSync(new URL(source, REPO_ROOT_URL), "utf8");
    assert.deepEqual(hookExitFailures({ [name]: body }), [], source);
  }
  const good =
    '#!/bin/sh\nset -u\n[ "${1:-}" = configure ] || exit 0\nrun || { warn x; exit 0; }\nexit 0\n';
  assert.deepEqual(hookExitFailures({ postinst: good, POSTUN: good.trimEnd() }), []);
  // 注释里的字样不算；关掉出错即退（set +e）不算开。
  assert.deepEqual(hookExitFailures({ postinst: `# set -e, then exit 1\nset +e\n${good}` }), []);

  const failuresOf = (body) => hookExitFailures({ postinst: body });
  for (const opened of ["set -e", "set -eu", "  set -ue", "set -o errexit"]) {
    assertOneFailure(failuresOf(`#!/bin/sh\n${opened}\nexit 0\n`), /postinst 开了出错即退/);
  }
  assertOneFailure(failuresOf("#!/bin/sh -e\nexit 0\n"), /postinst 开了出错即退/);
  assertOneFailure(failuresOf("#!/bin/sh\nrun || exit 1\nexit 0\n"), /第 2 行是 exit 1/);
  assertOneFailure(
    failuresOf('#!/bin/sh\nif bad; then exit "$rc"; fi\nexit 0\n'),
    /第 2 行是 exit "\$rc"/,
  );
  assertOneFailure(
    failuresOf("#!/bin/sh\nrun || { exit; }\nexit 0\n"),
    /第 2 行是 exit（不带数字）/,
  );
  assertOneFailure(
    failuresOf("#!/bin/sh\nif old; then exec other --flag; fi\nexit 0\n"),
    /第 2 行用 exec 换成了别的程序（exec other）/,
  );
  assertOneFailure(failuresOf('#!/bin/sh\nready || exec "$@"\nexit 0\n'), /（exec "\$@"）/);
  // 只做重定向的 exec、find 的 -exec 不算。
  const redirects = "exec >/dev/null 2>&1\nexec 3>&1\nexec 2>log\nfind . -exec true {} +\n";
  assert.deepEqual(failuresOf(`#!/bin/sh\n${redirects}exit 0\n`), []);
  // case 的分支：右括号后面也是语句开头（deb 的 `abort-upgrade) exit 1 ;;` 以前认不出）。
  const inCase = (branch) => failuresOf(`#!/bin/sh\ncase "$1" in\n  ${branch}\nesac\nexit 0\n`);
  assertOneFailure(inCase("abort-upgrade) exit 1 ;;"), /第 3 行是 exit 1/);
  assertOneFailure(inCase("(abort-upgrade) exit 1 ;;"), /第 3 行是 exit 1/);
  assertOneFailure(inCase("purge) exit 0 ;; remove|upgrade) exit 2 ;;"), /第 3 行是 exit 2/);
  assertOneFailure(inCase("*) exec other ;;"), /第 3 行用 exec 换成了别的程序（exec other）/);
  assert.deepEqual(inCase("purge) exit 0 ;; *) exit 0 ;;"), []);
  // 给 $(…)、$((…)) 收尾的右括号不算：后面的词只是参数。
  assert.deepEqual(failuresOf("#!/bin/sh\necho $(date) exit 1\nexit 0\n"), []);
  assert.deepEqual(failuresOf('#!/bin/sh\nwarn "$((1 + (2))) exit 3"\nexit 0\n'), []);
  assert.deepEqual(failuresOf("#!/bin/sh\nlog $(id -u) exec other\nexit 0\n"), []);
  // 文件头写明查不到的一种：trap 里的 exit 在引号里，这里不认。
  assert.deepEqual(failuresOf("#!/bin/sh\ntrap 'exit 1' TERM\nexit 0\n"), []);
  assertOneFailure(failuresOf("#!/bin/sh\nrun\n"), /postinst 的最后一行不是 exit 0/);
  // 末尾那句后面还跟着命令，等于没写。
  assertOneFailure(failuresOf("#!/bin/sh\nexit 0\nrun\n"), /最后一行不是 exit 0/);
  // 11-20 试验用过的那种写法：两样都犯。
  const both = hookExitFailures({ POSTIN: POSTINST });
  assert.equal(both.length, 2, both.join(" | "));
  assert.match(both[0], /POSTIN 开了出错即退/);
  assert.match(both[1], /POSTIN 的最后一行不是 exit 0/);
});

test("打包配置和登记表同口径：两种包的安装脚本、随包文件一一对应，rpm 只配两种包共用的那几个", () => {
  const { deb, rpm } = JSON.parse(readFileSync(LINUX_CONFIG_URL, "utf8")).bundle.linux;
  const inRepo = (relative) => `${TAURI_DIR}/${relative}`;
  const configured = (section, keys) =>
    Object.fromEntries(
      Object.entries(keys)
        .filter(([key]) => section[key] !== undefined)
        .map(([key, name]) => [name, inRepo(section[key])]),
    );
  assert.deepEqual(configured(deb, DEB_SCRIPT_KEYS), REGISTERED_HOOKS[PKG_KIND.DEB]);
  assert.deepEqual(configured(rpm, RPM_SCRIPT_KEYS), REGISTERED_HOOKS[PKG_KIND.RPM]);
  const filesOf = (section) =>
    Object.fromEntries(
      Object.entries(section.files ?? {}).map(([installed, source]) => [installed, inRepo(source)]),
    );
  // 每种包的随包文件 = 它的安装脚本要用的 + 两种包共用的，不多不少。
  const expected = (kind) => ({ ...HOOK_PAYLOAD_FILES[kind], ...SHARED_PACKAGE_FILES });
  assert.deepEqual(filesOf(deb), expected(PKG_KIND.DEB));
  assert.deepEqual(filesOf(rpm), expected(PKG_KIND.RPM));
  // 包不把 /etc 下的配置声明成自己的文件：那份由 postinst 管，老系统上根本不该出现。
  for (const section of [deb, rpm]) {
    assert.ok(Object.keys(filesOf(section)).every((installed) => !installed.startsWith("/etc/")));
  }
  assert.deepEqual(HOOK_PAYLOAD_FILES[PKG_KIND.RPM], {});
  // 出包前生成的随包文档不入库，不要求仓库里有。
  for (const source of Object.values(SHARED_PACKAGE_FILES)) {
    if (source.startsWith(GENERATED_DOC_DIR)) continue;
    assert.ok(existsSync(new URL(source, REPO_ROOT_URL)), `仓库里没有 ${source}`);
  }
});

test("特权能力：带了的文件报错并列出路径，没带的不报", () => {
  const entry = (caps) => ({
    path: `${INSTALL_PREFIX}/helper`,
    type: ENTRY_TYPE.FILE,
    mode: 0o755,
    owner: "root",
    group: "root",
    size: 1,
    caps,
  });
  const capped = checkEntries([entry("cap_net_raw=ep")]).failures;
  assert.ok(
    capped.some((failure) => /带特权能力.*\/helper$/.test(failure)),
    capped.join(" | "),
  );
  const plain = checkEntries([entry("")]).failures;
  assert.ok(!plain.some((failure) => failure.includes("特权能力")));
});

test("仓库布局的 linux/ 一层：出现在安装目录第一层就报错，名字相近的、更深处的不误伤", () => {
  const entry = (path, type = ENTRY_TYPE.FILE) => ({
    path,
    type,
    mode: 0o755,
    owner: "root",
    group: "root",
    size: 1,
  });
  const about = (entries) =>
    checkEntries(entries).failures.filter((failure) => failure.includes("仓库布局"));
  assertOneFailure(
    about([entry(`${INSTALL_PREFIX}/${SOURCE_LAYOUT_DIR}/ffmpeg/ffmpeg`)]),
    /linux\/ 目录进了包.*\/linux\/ffmpeg\/ffmpeg$/,
  );
  assertOneFailure(
    about([entry(`${INSTALL_PREFIX}/${SOURCE_LAYOUT_DIR}`, ENTRY_TYPE.DIR)]),
    /进了包/,
  );
  assert.deepEqual(
    about([
      entry(`${INSTALL_PREFIX}/ffmpeg/ffmpeg`),
      entry(`${INSTALL_PREFIX}/${SOURCE_LAYOUT_DIR}-headers/x`),
      entry(`${INSTALL_PREFIX}/python/lib/${SOURCE_LAYOUT_DIR}/x`),
    ]),
    [],
  );
});

test("打包配置：resources/linux/ 下的每一项都挪到安装目录第一层，目录名和主程序回退用的一致", () => {
  const { resources } = JSON.parse(readFileSync(LINUX_CONFIG_URL, "utf8")).bundle;
  const moved = Object.entries(resources).filter(([source]) =>
    source.startsWith(LINUX_RESOURCE_SOURCE),
  );
  assert.ok(moved.length > 0, "打包配置里没有 Linux 版的随包程序");
  for (const [source, target] of moved) {
    // 包里的位置 = 来源去掉 linux/ 这一层：主程序的回退就是按这个对应关系反推的。
    assert.equal(target, source.slice(LINUX_RESOURCE_SOURCE.length), source);
  }
  const rust = readFileSync(RUNTIME_BIN_URL, "utf8");
  assert.ok(
    rust.includes(`const DIR_LINUX_SOURCE: &str = "${SOURCE_LAYOUT_DIR}";`),
    "runtime_bin.rs 里的目录名和包检查里的不一致",
  );
});

test("修订号：给了期望值，deb 必须是 版本-修订、rpm 的 release 必须等于它，不带或不同都报错", () => {
  const meta = (kind, fields) => ({ kind, depends: [], ...fields });
  const deb = (version) => checkMetadata(meta(PKG_KIND.DEB, { version }), VERSION, "2");
  const rpm = (release) =>
    checkMetadata(meta(PKG_KIND.RPM, { version: VERSION, release }), VERSION, "2");
  const about = (failures) => failures.filter((failure) => /版本是|release 是/.test(failure));
  assert.deepEqual(about(deb(`${VERSION}-2`)), []);
  assert.deepEqual(about(rpm("2")), []);
  assertOneFailure(about(deb(VERSION)), /版本是 0\.4\.5，应为 0\.4\.5-2/);
  assertOneFailure(about(deb(`${VERSION}-1`)), /应为 0\.4\.5-2/);
  assertOneFailure(about(rpm("1")), /release 是 "1"，应为修订号 2/);
});

test("deb 的声卡库依赖：真包名必须写在虚名前面，只写虚名（11-20 第七轮的包）或写反都算缺", () => {
  // Ubuntu 24.04 上 libasound2 有两个提供者，只写它时干净系统装成了缺符号的兼容库，主程序启动即退。
  const others = REQUIRED_DEPENDS[PKG_KIND.DEB].filter((dep) => dep !== DEB_ALSA_DEPEND);
  const aboutDepends = (alsa) => {
    const depends = dependencyClauses([...others, alsa].join(", "), ",");
    const failures = checkMetadata({ kind: PKG_KIND.DEB, version: VERSION, depends }, VERSION);
    return failures.filter((failure) => failure.startsWith("依赖里缺"));
  };
  const missing = /^依赖里缺：libasound2t64 \| libasound2$/;
  assert.deepEqual(aboutDepends("libasound2t64 (>= 1.2.11) | libasound2"), []);
  assertOneFailure(aboutDepends("libasound2"), missing);
  assertOneFailure(aboutDepends("libasound2 | libasound2t64"), missing);
});
