/**
 * check-package 的纯逻辑之五：桌面入口文件。系统收到 stabledge:// 开头的链接、或者用户双击一个
 * .seplugin 文件时，按这个文件决定交给谁、怎么交：MimeType 里要登记这种链接和这种文件，
 * Exec 要指向主程序并带接收它们的占位符。少哪一样都到不了应用（插件的授权回跳走链接这条路）。
 * 另外不许写 Terminal=true：那样桌面环境会先开一个终端窗口、把主程序起在里面，用户每次启动都多看到一个窗口
 * （用户 11-25 定：本该在后台的进程不弹终端窗口）。
 * 不碰文件系统、不起子进程。
 */
import path from "node:path";

import { CURRENT_PRODUCT } from "./linux-product.mjs";
import { MAIN_PROGRAM, SEPLUGIN_MIME_TYPE } from "./package-constants.mjs";

/**
 * 应用登记的链接协议（src-tauri/tauri.conf.json 的 deep-link 配置；Me 是 tauri.me.conf.json 的
 * stabledge-me）和它在桌面入口里的写法。
 */
export const URL_SCHEME = CURRENT_PRODUCT.urlScheme;
export const URL_SCHEME_MIME = `x-scheme-handler/${URL_SCHEME}`;

const MAIN_GROUP = "[Desktop Entry]";
const GROUP_PATTERN = /^\[.*\]$/;
const COMMENT_MARK = "#";
const KEY_VALUE_SEP = "=";
const KEY = { EXEC: "Exec", MIME_TYPE: "MimeType", TERMINAL: "Terminal" };
/** 桌面入口规范里布尔值只有 true、false 两种写法；Terminal 不写就是 false。 */
const DESKTOP_TRUE = "true";
const LIST_SEP = ";";
/**
 * MimeType 列表里必须有的项。列表由打包工具拼（文件关联的类型和链接协议排在一起），谁先谁后、末尾
 * 带不带分号是它的事：这里只看每一项在不在列表里，不比整行。
 */
export const REQUIRED_MIME_TYPES = [
  URL_SCHEME_MIME,
  ...(CURRENT_PRODUCT.seplugin ? [SEPLUGIN_MIME_TYPE] : []),
];
/** 不登记 .seplugin 的形态（Me）：桌面入口里也不许写这种类型，免得和官方版抢「用它打开」。 */
export const FORBIDDEN_MIME_TYPES = CURRENT_PRODUCT.seplugin ? [] : [SEPLUGIN_MIME_TYPE];
/** 桌面入口规范里代表「传进来的链接」的占位符；Exec 里没有它，桌面环境不会把链接交给程序。 */
const URL_FIELD_CODES = ["%u", "%U"];

/** 只取 [Desktop Entry] 这一组的键值：别的组（比如右键菜单里的快捷操作）有同名的键，不能混进来。 */
export function desktopEntryFields(text) {
  const fields = {};
  let inMainGroup = false;
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (GROUP_PATTERN.test(line)) {
      inMainGroup = line === MAIN_GROUP;
      continue;
    }
    const sep = line.indexOf(KEY_VALUE_SEP);
    if (!inMainGroup || line.startsWith(COMMENT_MARK) || sep <= 0) continue;
    fields[line.slice(0, sep).trim()] = line.slice(sep + 1).trim();
  }
  return fields;
}

/** 桌面入口文件的内容 → 不合格项。 */
export function desktopEntryFailures(text) {
  const fields = desktopEntryFields(text);
  const mimeTypes = fields[KEY.MIME_TYPE] ?? "";
  const exec = fields[KEY.EXEC] ?? "";
  const failures = [];
  const declared = mimeTypes.split(LIST_SEP).map((item) => item.trim());
  for (const required of REQUIRED_MIME_TYPES) {
    if (declared.includes(required)) continue;
    failures.push(`${KEY.MIME_TYPE} 里没有登记 ${required}（现在是 "${mimeTypes}"）`);
  }
  for (const forbidden of FORBIDDEN_MIME_TYPES.filter((type) => declared.includes(type))) {
    failures.push(`${KEY.MIME_TYPE} 里登记了这个形态不该登记的 ${forbidden}`);
  }
  const [program, ...args] = exec.split(/\s+/);
  if (path.posix.basename(program) !== path.posix.basename(MAIN_PROGRAM)) {
    failures.push(`${KEY.EXEC} 启动的不是主程序 ${MAIN_PROGRAM}（现在是 "${exec}"）`);
  }
  if (!URL_FIELD_CODES.some((code) => args.includes(code))) {
    failures.push(
      `${KEY.EXEC} 里没有接收链接的占位符 ${URL_FIELD_CODES.join(" 或 ")}（现在是 "${exec}"）`,
    );
  }
  if (fields[KEY.TERMINAL] === DESKTOP_TRUE) {
    failures.push(
      `${KEY.TERMINAL} 写的是 ${DESKTOP_TRUE}：桌面环境会先开一个终端窗口再在里面起主程序（应为 false 或不写）`,
    );
  }
  return failures;
}
