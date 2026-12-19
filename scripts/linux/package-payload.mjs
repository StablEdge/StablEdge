/**
 * check-package 的纯逻辑之六：随包文件，也就是靠打包配置的 files 装进包、仓库里有登记源文件的那几个。
 * 分两类：只给某一种包的安装脚本用的（HOOK_PAYLOAD_FILES），两种包都带的（SHARED_PACKAGE_FILES）。
 * 这里管两件事：前一类只许出现在登记的那种包里；两类的内容都要和源文件比（比哪些由这里给出，
 * 从包里取文件的那一半在 package-io.mjs）。
 * 不碰文件系统、不起子进程。
 */
import {
  ENTRY_TYPE,
  HOOK_PAYLOAD_FILES,
  HOOK_PAYLOAD_MODE,
  OCTAL,
  SHARED_PACKAGE_FILES,
} from "./package-constants.mjs";

/**
 * 这种包里内容必须和仓库源文件逐字节相同的文件：包里的路径 → 源文件（相对仓库根）。
 * 两种包共用的也在里面：它们不经安装脚本，但一样是原样进系统目录的（类型说明文件由系统的触发器读进
 * 类型数据库），打包路上被改了、被换了，包照样打得出来。
 * sharedFiles 是这种包型带的共用文件（package-flavor.mjs 的 sharedFiles），不给就是图形包的那几个。
 */
export function packagedSources(kind, sharedFiles = SHARED_PACKAGE_FILES) {
  return { ...HOOK_PAYLOAD_FILES[kind], ...sharedFiles };
}

/**
 * 安装脚本要用的文件（HOOK_PAYLOAD_FILES）：登记在这种包下的必须在、是普通文件、权限是 644；
 * 登记在别种包下的不许带。entries 是包里的文件清单。内容对不对由读包的那一半另查。
 */
export function payloadFailures(kind, entries) {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const failures = [];
  for (const [owner, files] of Object.entries(HOOK_PAYLOAD_FILES)) {
    for (const file of Object.keys(files)) {
      const entry = byPath.get(file);
      if (owner !== kind) {
        if (entry) failures.push(`带了只该进 ${owner} 的文件（这种包里没有安装脚本管它）：${file}`);
      } else if (!entry || entry.type !== ENTRY_TYPE.FILE) {
        failures.push(`缺安装脚本要用的文件：${file}`);
      } else if (entry.mode !== HOOK_PAYLOAD_MODE) {
        failures.push(
          `${file} 的权限是 ${entry.mode.toString(OCTAL)}，应为 ${HOOK_PAYLOAD_MODE.toString(OCTAL)}`,
        );
      }
    }
  }
  return failures;
}
