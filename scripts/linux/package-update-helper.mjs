/**
 * check-package 的纯逻辑之七：更新安装小程序（src-tauri/update-helper）和 pkexec 认它的授权文件。
 *
 * 只有带应用内更新的包才带这两个文件。包检查拿不到出包时的环境变量，带没带更新看主程序里有没有更新公钥
 *（打包框架把更新插件的配置原样编成字符串常量；小程序的源码也约定公钥当普通字符串编进去）。三样同有同无：
 *
 * - 主程序里有公钥、包里却没有小程序：新包下载下来装不上；
 * - 包里有小程序、主程序里却没有公钥：不带更新的包多带了一个以 root 身份运行的程序；
 * - 两边的公钥不是同一把：主程序验过的包，小程序会拒收。
 *
 * 另管这两个文件自己的样子：各自正好一个普通文件，权限分别是 755、644，所在的两个目录里不许多出别的名字。
 * 属主、同组可写、setuid 这些由 package-core.mjs 的通用规则管；小程序必须静态链接、授权文件的内容必须和
 * 仓库里的源文件相同，要从包里取文件，在 package-update-helper-io.mjs。
 * 另有装好的包上跑一次小程序怎么算过（构建完当场也用同一条）。
 * 这里不碰文件系统、不起子进程。
 */
import {
  ENTRY_TYPE,
  OCTAL,
  POLKIT_ACTIONS_DIR,
  UPDATE_HELPER_DIR,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
} from "./package-constants.mjs";

export const UPDATE_HELPER_MODE = 0o755;
export const UPDATE_POLICY_MODE = 0o644;

/**
 * 不带参数跑一次小程序：它在第 0 步（核对身份和参数，update-helper/src/flow.rs）就拒绝，还没加锁、没建目录，
 * 普通用户和 root 跑都一样。打得出这一行，说明程序在这台机器上起得来，给宿主的结果也是约定的写法。
 * 小程序没有问版本的参数，所以拿这一条当「起得来」的证据。退出码和这一行里的 code 是同一个数（report.rs）。
 */
export const HELPER_REFUSAL_ARGS = [];
export const HELPER_REFUSAL_EXIT = 10;
export const HELPER_REFUSAL_LINE = `{"v":1,"code":${HELPER_REFUSAL_EXIT},"result":"bad_request","detail":""}`;

/** output 是小程序的标准输出（后面跟着标准错误也行）：有没有那一行拒绝。 */
export function helperRefused(output) {
  return String(output).includes(HELPER_REFUSAL_LINE);
}

/** minisign 公钥文件第一行开头的几个字。更新公钥的写法是把整个公钥文件再做一次 base64（Tauri 的写法）。 */
const PUBKEY_FILE_START = "untrusted comment:";
/** 那几个字正好 18 字节，base64 后是完整的 6 组，所以每一把更新公钥的原文都以这一段开头。 */
export const PUBKEY_PREFIX = Buffer.from(PUBKEY_FILE_START).toString("base64");
/**
 * 从开头那一段起最多看这么多个字符。打包工具生成的公钥文件是 114 字节（第一行带 16 位密钥编号），
 * 再做 base64 是 152 个字符；第一行的说明写长一些也还在这个范围里。
 */
export const MAX_PUBKEY_CHARS = 512;
/** 大文件一段一段地找，每段这么多字节（主程序有一百多 MB，不整个读进内存）。 */
const SCAN_CHUNK_BYTES = 4 * 1024 * 1024;
const BASE64_GROUP_CHARS = 4;
const BASE64_RUN = /^[A-Za-z0-9+/]*={0,2}/;
/** 公钥文件的第二行：2 字节算法、8 字节密钥编号、32 字节公钥，共 42 字节，base64 后正好这么多个字符。 */
const KEY_LINE_CHARS = 56;
const KEY_LINE = new RegExp(`^[A-Za-z0-9+/]{${KEY_LINE_CHARS}}`);
const LINE_BREAK = "\n";
/** 一个字节对一个字符，不会因为不是合法的 UTF-8 而丢字节。 */
const BYTE_ENCODING = "latin1";

/**
 * text 是以 PUBKEY_PREFIX 开头的一段文字：认得出就返回公钥那一行（两把公钥是不是同一把只比这一行），
 * 认不出返回 null。程序里字符串常量一个挨一个，公钥原文后面可能紧跟着别的字符，所以只取到解开以后
 * 第二行的前 56 个字符，再往后是什么都不看。
 */
export function pubkeyKeyLine(text) {
  const run = BASE64_RUN.exec(String(text).slice(0, MAX_PUBKEY_CHARS))[0];
  if (!run.startsWith(PUBKEY_PREFIX)) return null;
  const whole = run.slice(0, run.length - (run.length % BASE64_GROUP_CHARS));
  const lines = Buffer.from(whole, "base64").toString(BYTE_ENCODING).split(LINE_BREAK);
  return KEY_LINE.exec(lines[1] ?? "")?.[0] ?? null;
}

/** buffer 里出现的全部更新公钥（各取公钥那一行），去掉重复的，按出现的先后。 */
export function pubkeysIn(buffer) {
  const prefix = Buffer.from(PUBKEY_PREFIX, BYTE_ENCODING);
  const found = new Set();
  let at = buffer.indexOf(prefix);
  while (at !== -1) {
    const key = pubkeyKeyLine(buffer.toString(BYTE_ENCODING, at, at + MAX_PUBKEY_CHARS));
    if (key) found.add(key);
    at = buffer.indexOf(prefix, at + prefix.length);
  }
  return [...found];
}

/**
 * 同 pubkeysIn，给大文件用：readAt(offset, length) 返回文件里的一段（读不满就返回短的），size 是文件大小。
 * 每段多读 MAX_PUBKEY_CHARS 个字节：正好跨在两段交界上的公钥，在前一段里也看得全。
 */
export function pubkeysInFile(readAt, size, chunkBytes = SCAN_CHUNK_BYTES) {
  const found = new Set();
  for (let offset = 0; offset < size; offset += chunkBytes) {
    for (const key of pubkeysIn(readAt(offset, chunkBytes + MAX_PUBKEY_CHARS))) found.add(key);
  }
  return [...found];
}

const PARTS = [
  { file: UPDATE_HELPER_PROGRAM, dir: UPDATE_HELPER_DIR, mode: UPDATE_HELPER_MODE },
  { file: UPDATE_POLICY_FILE, dir: POLKIT_ACTIONS_DIR, mode: UPDATE_POLICY_MODE },
];

/**
 * 清单上看得出的问题。entries 是包里的文件清单；返回 { helper, policy, failures }，
 * 前两个是包里有没有小程序、有没有授权文件。
 */
export function updateHelperEntryFailures(entries) {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const failures = [];
  for (const { file, dir, mode } of PARTS) {
    const extra = entries.filter(
      (entry) => entry.path.startsWith(`${dir}/`) && entry.path !== file,
    );
    if (extra.length > 0) {
      failures.push(`${dir} 里多出的名字：${extra.map((entry) => entry.path).join(", ")}`);
    }
    const entry = byPath.get(file);
    if (!entry) continue;
    if (entry.type !== ENTRY_TYPE.FILE) {
      failures.push(`${file} 不是普通文件`);
    } else if (entry.mode !== mode) {
      failures.push(`${file} 的权限是 ${entry.mode.toString(OCTAL)}，应为 ${mode.toString(OCTAL)}`);
    }
  }
  const [helper, policy] = PARTS.map(({ file }) => byPath.has(file));
  if (helper && !policy) {
    failures.push(
      `带了更新安装小程序，却没带授权文件 ${UPDATE_POLICY_FILE}：pkexec 不认它，新包装不上`,
    );
  } else if (policy && !helper) {
    failures.push(`带了授权文件，却没带它授权的程序 ${UPDATE_HELPER_PROGRAM}`);
  }
  return { helper, policy, failures };
}

/**
 * 小程序和主程序里的更新公钥对不对得上。helperPresent：包里有没有小程序；mainKeys、helperKeys：
 * 各自程序里找到的公钥（pubkeysIn 的结果）。哪一个是 null 表示那个程序没取出来：那一项调用方已经报了，
 * 这里不再拿「没有公钥」下结论。
 */
export function pubkeyFailures({ helperPresent, mainKeys, helperKeys }) {
  if (mainKeys === null || (helperPresent && helperKeys === null)) return [];
  if (!helperPresent) {
    if (mainKeys.length === 0) return [];
    return [
      `主程序里有更新公钥（这是带应用内更新的包），包里却没有更新安装小程序 ${UPDATE_HELPER_PROGRAM}：新包下载下来装不上`,
    ];
  }
  if (helperKeys.length === 0) {
    return [`${UPDATE_HELPER_PROGRAM} 里找不到更新公钥：它会拒绝一切请求`];
  }
  if (mainKeys.length === 0) {
    return [
      `包里带了更新安装小程序，主程序里却找不到更新公钥：不带应用内更新的包不该带它（多一个以 root 身份运行的程序）`,
    ];
  }
  const same =
    mainKeys.length === helperKeys.length && mainKeys.every((key) => helperKeys.includes(key));
  if (same) return [];
  return [
    `更新安装小程序内置的更新公钥和主程序里的不是同一把（主程序：${mainKeys.join("、")}；小程序：${helperKeys.join("、")}）：主程序验过的包小程序会拒收`,
  ];
}
