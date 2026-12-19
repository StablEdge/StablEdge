/**
 * 桌面入口文件的检查，以及「登记的是哪种链接、交给哪个入口」这几处写法有没有和原出处走散。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BUNDLED_PROGRAM,
  DESKTOP_ENTRY_FILE,
  FONT_CHECK_LANGS,
  INSTALL_PREFIX,
  MAIN_PROGRAM,
  MIME_PACKAGES_DIR,
  SEPLUGIN_EXTENSION,
  SEPLUGIN_MIME_TYPE,
  SESSION_ONLY_RECOMMENDS,
} from "./package-constants.mjs";
import {
  REQUIRED_MIME_TYPES,
  URL_SCHEME,
  URL_SCHEME_MIME,
  desktopEntryFailures,
  desktopEntryFields,
} from "./package-desktop.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (file) => fs.readFileSync(path.join(REPO_ROOT, file), "utf-8");
/** 11-20 第五轮容器里出的 deb 里的那一份，原样。那时还没登记 .seplugin 这种文件。 */
const ENTRY_1120 = `[Desktop Entry]
Categories=Office;
Comment=StablEdge desktop AI agent
Comment[zh_CN]=StablEdge 桌面智能体
Exec=stabledge %U
StartupWMClass=stabledge
Icon=stabledge
Name=StablEdge
Terminal=false
Type=Application
MimeType=x-scheme-handler/stabledge
`;
const MIME_LINE_1120 = `MimeType=${URL_SCHEME_MIME}`;
const EXEC_LINE_1120 = "Exec=stabledge %U";
/** 打包工具现在拼出来的顺序（文件类型在前、链接协议在后），末尾的分号是我们模板加的。 */
const MIME_LINE = `MimeType=${SEPLUGIN_MIME_TYPE};${URL_SCHEME_MIME};`;
/** 主程序名（Q-321 用户 12-02 定甲：改名 stabledge-desktop）。打包工具拿它填 Exec。 */
const MAIN_NAME = path.posix.basename(MAIN_PROGRAM);
const EXEC_LINE = `Exec=${MAIN_NAME} %U`;
const ENTRY = ENTRY_1120.replace(MIME_LINE_1120, MIME_LINE).replace(EXEC_LINE_1120, EXEC_LINE);

function assertOneFailure(failures, pattern) {
  assert.equal(failures.length, 1, failures.join(" | "));
  assert.match(failures[0], pattern);
}

test("登记了链接和 .seplugin、交给主程序：合格；两项谁先谁后、带不带末尾分号都认", () => {
  assert.deepEqual(REQUIRED_MIME_TYPES, [URL_SCHEME_MIME, SEPLUGIN_MIME_TYPE]);
  assert.deepEqual(desktopEntryFailures(ENTRY), []);
  const withMimeLine = (line) => ENTRY.replace(MIME_LINE, line);
  for (const line of [
    `MimeType=${URL_SCHEME_MIME};${SEPLUGIN_MIME_TYPE};`,
    `MimeType=${URL_SCHEME_MIME};${SEPLUGIN_MIME_TYPE}`,
    `MimeType=${SEPLUGIN_MIME_TYPE};${URL_SCHEME_MIME}`,
    `MimeType=${SEPLUGIN_MIME_TYPE}; text/plain ;${URL_SCHEME_MIME};`,
  ]) {
    assert.deepEqual(desktopEntryFailures(withMimeLine(line)), [], line);
  }
  // Exec 写成完整路径、带别的参数、占位符用小写，都认。
  const fullPath = ENTRY.replace(EXEC_LINE, `Exec=${MAIN_PROGRAM} --flag %u`);
  assert.deepEqual(desktopEntryFailures(fullPath), []);
});

test("11-20 包里的桌面入口：链接登记了；报缺 .seplugin，另报 Exec 还是改名前的主程序（Q-321）", () => {
  const failures = desktopEntryFailures(ENTRY_1120);
  assert.equal(failures.length, 2, failures.join(" | "));
  assert.match(
    failures[0],
    /MimeType 里没有登记 application\/x-stabledge-plugin（现在是 "x-scheme-handler\/stabledge"）/,
  );
  assert.match(failures[1], /Exec 启动的不是主程序 .*（现在是 "stabledge %U"）/);
  // 只把 Exec 换成现在的主程序：又只剩缺 .seplugin 这一项。
  assertOneFailure(
    desktopEntryFailures(ENTRY_1120.replace(EXEC_LINE_1120, EXEC_LINE)),
    /MimeType 里没有登记 application\/x-stabledge-plugin/,
  );
});

test("没登记链接、没登记 .seplugin、Exec 不接链接、Exec 不是主程序，各自报错", () => {
  const withMimeLine = (line) => ENTRY.replace(MIME_LINE, line);
  assertOneFailure(
    desktopEntryFailures(withMimeLine(`MimeType=${SEPLUGIN_MIME_TYPE};`)),
    /MimeType 里没有登记 x-scheme-handler\/stabledge（现在是 "application\/x-stabledge-plugin;"）/,
  );
  assertOneFailure(
    desktopEntryFailures(withMimeLine(`MimeType=${URL_SCHEME_MIME};`)),
    /MimeType 里没有登记 application\/x-stabledge-plugin/,
  );
  // 整行都没有：两项各报一条。
  const noLine = desktopEntryFailures(ENTRY.replace(`${MIME_LINE}\n`, ""));
  assert.equal(noLine.length, 2, noLine.join(" | "));
  assert.ok(noLine.every((failure) => failure.includes('现在是 ""')));
  // 名字只是开头相同的另一种链接、另一种文件不算。
  assertOneFailure(
    desktopEntryFailures(ENTRY.replace(URL_SCHEME_MIME, `${URL_SCHEME_MIME}-dev`)),
    /MimeType 里没有登记 x-scheme-handler\/stabledge（/,
  );
  assertOneFailure(
    desktopEntryFailures(ENTRY.replace(SEPLUGIN_MIME_TYPE, `${SEPLUGIN_MIME_TYPE}-dev`)),
    /MimeType 里没有登记 application\/x-stabledge-plugin（/,
  );
  assertOneFailure(
    desktopEntryFailures(ENTRY.replace(EXEC_LINE, `Exec=${MAIN_NAME}`)),
    new RegExp(`Exec 里没有接收链接的占位符 %u 或 %U（现在是 "${MAIN_NAME}"）`),
  );
  assertOneFailure(
    desktopEntryFailures(ENTRY.replace(EXEC_LINE, "Exec=agent-desktop %U")),
    /Exec 启动的不是主程序/,
  );
  assert.equal(desktopEntryFailures("").length, REQUIRED_MIME_TYPES.length + 2);
});

test("Terminal=true 不合格；写 false、不写都合格；别的组里的不算", () => {
  assertOneFailure(
    desktopEntryFailures(ENTRY.replace("Terminal=false", "Terminal=true")),
    /^Terminal 写的是 true：桌面环境会先开一个终端窗口/,
  );
  // 等号两边带空白的写法桌面环境也认，同样算。
  assertOneFailure(
    desktopEntryFailures(ENTRY.replace("Terminal=false", "Terminal = true")),
    /^Terminal 写的是 true/,
  );
  assert.ok(ENTRY.includes("Terminal=false\n"));
  assert.deepEqual(desktopEntryFailures(ENTRY.replace("Terminal=false\n", "")), []);
  const inAction = `${ENTRY}\n[Desktop Action shell]\nExec=stabledge --shell\nTerminal=true\n`;
  assert.deepEqual(desktopEntryFailures(inAction), []);
});

test("只读 [Desktop Entry] 这一组：别的组里同名的键、注释、空行都不算", () => {
  const withAction = `# ${MIME_LINE}\n\n[Desktop Entry]\n${EXEC_LINE}\n\n[Desktop Action new]\nExec=other\n${MIME_LINE}\n`;
  assert.deepEqual(desktopEntryFields(withAction), { Exec: `${MAIN_NAME} %U` });
  const failures = desktopEntryFailures(withAction);
  assert.equal(failures.length, REQUIRED_MIME_TYPES.length, failures.join(" | "));
  assert.ok(failures.every((failure) => failure.includes("MimeType 里没有登记")));
});

test("同口径：应用登记的协议、桌面入口模板、真装检查脚本里写的是同一个协议和同一个入口", () => {
  const { schemes } = JSON.parse(read("src-tauri/tauri.conf.json")).plugins["deep-link"].desktop;
  assert.deepEqual(schemes, [URL_SCHEME]);
  // 模板里这两行由打包工具填值；谁把占位符改掉，链接和文件就传不进来了。
  // 打包工具拼的列表末尾不带分号，桌面入口规范要求列表以分号结尾，所以模板自己补一个。
  const template = read("src-tauri/linux/stabledge.desktop.hbs");
  assert.match(template, /^Exec=\{\{exec\}\} %U$/m);
  assert.match(template, /^MimeType=\{\{mime_type\}\};$/m);
  // 模板里这一行是写死的，不经打包工具填；改成 true 桌面环境就会先弹一个终端窗口。
  assert.match(template, /^Terminal=false$/m);
  // 这一行也是写死的。没有它，桌面环境经这个入口起第二个进程时（点 stabledge:// 链接、双击 .seplugin）
  // 不往环境变量里放激活凭证（GLib 只在 StartupNotify=true 时放），已经开着的窗口就提不到前面
  // （src-tauri/src/single_instance_linux.rs 靠这份凭证）。
  assert.match(template, /^StartupNotify=true$/m);
  const verify = read("scripts/linux/verify-install.sh");
  assert.ok(verify.includes(`readonly URL_SCHEME_MIME="${URL_SCHEME_MIME}"`));
  assert.ok(verify.includes(`readonly DESKTOP_ENTRY="${path.posix.basename(DESKTOP_ENTRY_FILE)}"`));
  assert.ok(
    verify.includes(`readonly APPLICATIONS_DIR="${path.posix.dirname(DESKTOP_ENTRY_FILE)}"`),
  );
});

test("同口径：真装检查脚本问 .seplugin 时用的类型名、扩展名、数据库位置、内置 Python，和登记表是同一套", () => {
  const verify = read("scripts/linux/verify-install.sh");
  const declares = (name, value) => verify.includes(`readonly ${name}="${value}"`);
  assert.ok(declares("SEPLUGIN_MIME_TYPE", SEPLUGIN_MIME_TYPE));
  assert.ok(declares("SEPLUGIN_EXTENSION", SEPLUGIN_EXTENSION));
  // 说明文件装在 <数据库目录>/packages/，系统把它们汇总成同一个目录下的 globs2。
  assert.ok(declares("MIME_GLOBS_FILE", `${path.posix.dirname(MIME_PACKAGES_DIR)}/globs2`));
  // 认「同秒」比的是说明文件目录和数据库的 version 文件，重建的是数据库目录。
  assert.ok(declares("MIME_DIR", path.posix.dirname(MIME_PACKAGES_DIR)));
  assert.ok(declares("MIME_PACKAGES_DIR", MIME_PACKAGES_DIR));
  assert.ok(declares("MIME_VERSION_FILE", `${path.posix.dirname(MIME_PACKAGES_DIR)}/version`));
  assert.ok(declares("INSTALL_PREFIX", INSTALL_PREFIX));
  const python = BUNDLED_PROGRAM.PYTHON3;
  assert.ok(python.startsWith(`${INSTALL_PREFIX}/`));
  assert.ok(
    declares("PYTHON_IN_PACKAGE", `\${INSTALL_PREFIX}${python.slice(INSTALL_PREFIX.length)}`),
  );
  // 补装推荐的字体包以后问的那几种语言。
  assert.ok(declares("FONT_LANGS", FONT_CHECK_LANGS.join(" ")));
  // 推荐的包里只问源里有没有、不补装的那几个（只在桌面会话里用得上：文件管理器、门户服务）。
  assert.ok(declares("SESSION_ONLY_RECOMMENDS", SESSION_ONLY_RECOMMENDS.join(" ")));
  // 五段检查和「同秒」那段函数都接进了容器里要跑的那一串：少接一段，脚本照样跑完、照样报过。
  const inner = verify.slice(verify.indexOf('readonly INNER="'));
  const checks = ["MIME_DB_CHECK", "SCHEME_CHECK", "SEPLUGIN_CHECK", "FONTS_CHECK", "REMOVE_CHECK"];
  // 字体那段要排在卸载前面：推荐了哪几个是问装好的包自己的，卸了就问不到了。
  assert.ok(inner.indexOf("${FONTS_CHECK}") < inner.indexOf("${REMOVE_CHECK}"));
  // 图形包不带终端版（Q-296），它那一串不问套命令。
  assert.ok(!inner.includes("HEADLESS_CHECK"));
  // 问「源里有没有」的那个函数要先定义，字体那段才用得上。
  assert.ok(inner.includes("${REPO_HAS}"));
  assert.ok(inner.indexOf("${REPO_HAS}") < inner.indexOf("${FONTS_CHECK}"));
  for (const part of ["MIME_DB_SETTLE", ...checks]) {
    assert.ok(inner.includes(`\${${part}}`), part);
  }
  // 装完、卸完判数据库之前各认一次同秒；认的那段必须排在用它的检查前面。
  assert.equal(verify.match(/mime_db_settle (装完|卸完)$/gm)?.length, 2);
  assert.ok(inner.indexOf("${MIME_DB_SETTLE}") < inner.indexOf("${MIME_DB_CHECK}"));
});
