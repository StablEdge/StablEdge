/**
 * 和产品形态（linux-product.mjs）有关的检查，纯逻辑：
 *
 * - forbiddenDistFailures：包里不许带的 Python 库（Me 禁 langgraph、langchain、langsmith）。按路径段认：
 *   包目录、dist-info、单文件模块、PyInstaller 解出来的同名目录都算，大小写和 - _ 不分。
 * - coexistFailures：要同机并存的两个包，文件和软链的交集必须为空。目录不算（/usr/bin 这类是大家共用的，
 *   两个包都列出来是正常的）；dpkg、rpm 碰到两个包装同一个文件会拒装或互相覆盖，卸一个就把另一个的删了。
 *   两个包里有一个声明了和另一个冲突（conflictDeclared，同一形态的纯终端包和图形包）就不用比：包管理器不让它们同机。
 * - updaterKeyId：更新公钥（minisign 公钥文件整个再做一次 base64）的密钥编号，用来拦「Me 用了官方的钥匙」。
 * - programLiteralRules、programLiteralFailures：纯终端包里的宿主和客户端二进制里必须有、不许有的字面量
 *  （形态的标识、别的形态的标识和站点、禁用的更新公钥、release-literals 的地址明文）。
 *
 * 不碰文件系统、不起子进程。
 */
import { FORBIDDEN_RELEASE_LITERALS, findForbiddenLiterals } from "../release-literals.mjs";
import { ENTRY_TYPE, MAX_LISTED_PATHS } from "./package-constants.mjs";
import { pubkeyKeyLine } from "./package-update-helper.mjs";

const PATH_SEP = "/";
const LIST_SEP = "、";
/** Python 的发行包名里 - _ . 是一回事（PEP 503），比之前统一换成 _ 再比。 */
const DIST_NAME_SEPARATORS = /[-.]+/g;
const DIST_NAME_JOIN = "_";
/** 公钥那一行解开后：2 字节算法、8 字节密钥编号（小端）、32 字节公钥。 */
const KEY_ID_START = 2;
const KEY_ID_END = 10;
const HEX = "hex";
const BASE64 = "base64";
/** minisign 公钥文件第一行注释在密钥编号前面的那一段。 */
const PUBKEY_COMMENT_PREFIX = "untrusted comment: minisign public key: ";
/** base64 每 3 字节编成 4 个字符：开头凑整 3 字节的那一段编出来和后面是什么无关。 */
const BASE64_GROUP_BYTES = 3;

function normalizedSegment(segment) {
  return segment.toLowerCase().replace(DIST_NAME_SEPARATORS, DIST_NAME_JOIN);
}

/** 这条路径里第一段以禁用名字开头的，返回那个名字；没有返回 null。 */
export function forbiddenDistIn(entryPath, forbidden) {
  const names = forbidden.map(normalizedSegment);
  for (const segment of entryPath.split(PATH_SEP)) {
    const normalized = normalizedSegment(segment);
    const hit = names.find((name) => normalized.startsWith(name));
    if (hit) return hit;
  }
  return null;
}

/** entries 是包里的条目（{ path }）；forbidden 为空时什么都不查。 */
export function forbiddenDistFailures(entries, forbidden) {
  if (!forbidden || forbidden.length === 0) return [];
  const byName = new Map();
  for (const entry of entries) {
    const hit = forbiddenDistIn(entry.path, forbidden);
    if (hit) byName.set(hit, [...(byName.get(hit) ?? []), entry.path]);
  }
  return [...byName].map(([name, paths]) => {
    const shown = paths.slice(0, MAX_LISTED_PATHS).join(LIST_SEP);
    const more = paths.length > MAX_LISTED_PATHS ? ` 等 ${paths.length} 处` : "";
    return `包里带了不许带的 Python 库 ${name}：${shown}${more}`;
  });
}

/** 两个包的条目 → 两边都有的文件和软链（目录不算），按路径排好。 */
export function sharedPaths(entriesA, entriesB) {
  const notDir = (entry) => entry.type !== ENTRY_TYPE.DIR;
  const inA = new Set(entriesA.filter(notDir).map((entry) => entry.path));
  return [...new Set(entriesB.filter(notDir).map((entry) => entry.path))]
    .filter((entryPath) => inA.has(entryPath))
    .sort();
}

/** a、b 是 { name, conflicts }（包名、它声明冲突的包名）：任何一边点了另一边的名字就算互斥。 */
export function conflictDeclared(a, b) {
  return a.conflicts.includes(b.name) || b.conflicts.includes(a.name);
}

/** 并存检查：交集必须为空。labelA、labelB 是报错里认包用的名字。 */
export function coexistFailures(entriesA, entriesB, labelA, labelB) {
  const shared = sharedPaths(entriesA, entriesB);
  if (shared.length === 0) return [];
  const shown = shared.slice(0, MAX_LISTED_PATHS).join(LIST_SEP);
  return [`${labelA} 和 ${labelB} 有 ${shared.length} 个相同的文件，不能同机并存：${shown}`];
}

/**
 * 密钥编号为 keyId 的那把更新公钥在程序里可能露出来的样子：编号本身，和 tauri 配置的写法（整个公钥文件
 * 再做一次 base64）的开头一段——文件以带编号的注释开头，取凑整 3 字节的前缀编出来是定的。
 */
export function updaterKeyNeedles(keyId) {
  const comment = Buffer.from(`${PUBKEY_COMMENT_PREFIX}${keyId}`);
  const aligned = comment.subarray(0, comment.length - (comment.length % BASE64_GROUP_BYTES));
  return [keyId, aligned.toString(BASE64)];
}

/**
 * 纯终端包里宿主、客户端的字面量规则：required 每个都得有，forbidden 一个都不许有。
 * 取自产品表的 terminalProgramMarkers、forbiddenUpdaterKeyIds，再加 release-literals 的地址明文（所有形态都查）。
 */
export function programLiteralRules(product) {
  return {
    required: [...product.terminalProgramMarkers.required],
    forbidden: [
      ...product.terminalProgramMarkers.forbidden,
      ...product.forbiddenUpdaterKeyIds.flatMap(updaterKeyNeedles),
      ...FORBIDDEN_RELEASE_LITERALS,
    ],
  };
}

/** program 是包里的路径，bytes 是它的内容（Buffer）。按 latin1 和 UTF-16LE 各找一遍，返回不合格项。 */
export function programLiteralFailures(program, bytes, rules) {
  const found = new Set(findForbiddenLiterals(bytes, [...rules.required, ...rules.forbidden]));
  return [
    ...rules.required
      .filter((literal) => !found.has(literal))
      .map((literal) => `${program} 里没有 ${literal}：编的不是这个形态（漏开了产品的 feature？）`),
    ...rules.forbidden
      .filter((literal) => found.has(literal))
      .map((literal) => `${program} 里有不许出现的 ${literal}`),
  ];
}

/** 更新公钥的密钥编号（大写十六进制，和 minisign 第一行注释里写的一样）；认不出返回 null。 */
export function updaterKeyId(pubkey) {
  const line = pubkeyKeyLine(pubkey);
  if (line === null) return null;
  const raw = Buffer.from(line, BASE64);
  return Buffer.from(raw.subarray(KEY_ID_START, KEY_ID_END)).reverse().toString(HEX).toUpperCase();
}
