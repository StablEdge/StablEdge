/**
 * sign-packages 的纯逻辑：公钥指纹、校验清单、各个工具输出怎么判读、删临时目录之前怎么核对。
 * 不读盘、不起进程，sign-packages.mjs 拿这里的结果去执行。
 */
import { createHash } from "node:crypto";
import path from "node:path";

/** 发布签名密钥的指纹（40 位，公开值）。换钥匙等于所有用户重新信任一次，所以钉在这里，和仓库里的公钥文件有单测对着。 */
export const RELEASE_KEY_FINGERPRINT = "AFAFA74B79875D8D63AF297C6445D0D2F5DDFAEA";
/** 仓库里留的那份发布公钥，相对仓库根。 */
export const RELEASE_PUBLIC_KEY = "src-tauri/linux/stabledge-release.asc";
/** 公钥和安装包放同一个目录发布时用的文件名。 */
export const PUBLISHED_KEY_NAME = "stabledge-release.asc";
export const CHECKSUMS_NAME = "SHA256SUMS";
export const SIGNATURE_SUFFIX = ".asc";
/** 用的不是发布密钥时，在产物目录里放这个文件：防止演练的产物被当成正式的传上去。 */
export const REHEARSAL_NOTE_NAME = "REHEARSAL-NOT-FOR-RELEASE.txt";

/** 放私钥的临时目录：名字的前缀、里面的标记文件。删之前两样都要对上。 */
export const WORK_DIR_PREFIX = "stabledge-sign.";
export const MARKER_NAME = ".stabledge-sign-work-dir";
export const MARKER_MAGIC = "stabledge sign-packages work dir";
/** 临时目录必须在这些文件系统上：内容只在内存里，不写硬盘。 */
export const MEMORY_FILESYSTEMS = ["tmpfs", "ramfs"];
/** 签名代理不缓存口令：每签一次都要重新输。 */
export const AGENT_CONF_TEXT = "default-cache-ttl 0\nmax-cache-ttl 0\n";
/** 远程模式：口令从标准输入给时，命令行上只认这一种写法。 */
export const PASSPHRASE_FROM_STDIN = "-";
/** gpg-preset-passphrase 一次最多读这么多字节；更长的口令它会截断，所以在这边就拒掉。 */
export const MAX_PASSPHRASE_BYTES = 255;
/** 远程模式下预置的口令在签名代理里留多久：够签完一组包；收尾时代理整个停掉，缓存跟着没了。 */
export const REMOTE_CACHE_SECONDS = 3600;
/** 远程模式下签名代理的输入框程序：直接失败。预置没生效或口令不对时，签名失败而不是去问人。 */
export const NO_PINENTRY_PROGRAM = "/usr/bin/false";
export const REMOTE_AGENT_CONF_TEXT =
  "allow-preset-passphrase\n" +
  `default-cache-ttl ${REMOTE_CACHE_SECONDS}\n` +
  `max-cache-ttl ${REMOTE_CACHE_SECONDS}\n` +
  `pinentry-program ${NO_PINENTRY_PROGRAM}\n`;
const CARRIAGE_RETURN = 0x0d;
export const SIGN_DIGEST = "SHA512";
/** 经远程登录的会话里会带上的环境变量；用发布密钥签名必须本人在机器前。 */
export const REMOTE_SESSION_ENV = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"];

const ARMOR_BEGIN = "-----BEGIN PGP PUBLIC KEY BLOCK-----";
const ARMOR_END = "-----END PGP PUBLIC KEY BLOCK-----";
const ARMOR_CHECKSUM_MARK = "=";
const PACKET_MARK = 0x80;
const NEW_FORMAT_BIT = 0x40;
const NEW_FORMAT_TAG_MASK = 0x3f;
const OLD_FORMAT_TAG_MASK = 0x0f;
const OLD_FORMAT_LENGTH_MASK = 0x03;
const PUBLIC_KEY_TAG = 6;
const KEY_VERSION_4 = 4;
/** v4 指纹的算法：对「0x99、两字节长度、密钥包正文」取 SHA-1（RFC 4880 12.2）。 */
const FINGERPRINT_PREFIX = 0x99;
const FINGERPRINT_HASH = "sha1";
const MAX_FINGERPRINTED_LENGTH = 0xffff;
const ONE_OCTET_MAX = 191;
const TWO_OCTET_MAX = 223;
const TWO_OCTET_BASE = 192;
const FOUR_OCTET_MARK = 255;
const FINGERPRINT_GROUP = 4;

function firstPacket(bytes) {
  const first = bytes[0];
  if (first === undefined || !(first & PACKET_MARK)) {
    throw new Error("公钥文件的内容不是 OpenPGP 数据");
  }
  if (first & NEW_FORMAT_BIT) {
    const tag = first & NEW_FORMAT_TAG_MASK;
    const lead = bytes[1];
    if (lead <= ONE_OCTET_MAX) return { tag, start: 2, length: lead };
    if (lead <= TWO_OCTET_MAX) {
      return { tag, start: 3, length: ((lead - TWO_OCTET_BASE) << 8) + bytes[2] + TWO_OCTET_BASE };
    }
    if (lead === FOUR_OCTET_MARK) return { tag, start: 6, length: bytes.readUInt32BE(2) };
    throw new Error("公钥文件的第一个包是分段长度，不认");
  }
  const tag = (first >> 2) & OLD_FORMAT_TAG_MASK;
  const lengthType = first & OLD_FORMAT_LENGTH_MASK;
  if (lengthType === 0) return { tag, start: 2, length: bytes[1] };
  if (lengthType === 1) return { tag, start: 3, length: bytes.readUInt16BE(1) };
  if (lengthType === 2) return { tag, start: 5, length: bytes.readUInt32BE(1) };
  throw new Error("公钥文件的第一个包没有写长度，不认");
}

/** ASCII 封装的公钥文件里主钥的指纹（40 位大写十六进制）。只认 v4 密钥。 */
export function armoredKeyFingerprint(armor) {
  const lines = armor.split(/\r?\n/).map((line) => line.trimEnd());
  const begin = lines.indexOf(ARMOR_BEGIN);
  const end = lines.indexOf(ARMOR_END);
  const blank = lines.indexOf("", begin);
  if (begin < 0 || end < begin || blank < 0 || blank > end) {
    throw new Error("不是 ASCII 封装的 OpenPGP 公钥文件");
  }
  const data = lines.slice(blank + 1, end).filter((line) => !line.startsWith(ARMOR_CHECKSUM_MARK));
  const bytes = Buffer.from(data.join(""), "base64");
  const { tag, start, length } = firstPacket(bytes);
  const body = bytes.subarray(start, start + length);
  if (tag !== PUBLIC_KEY_TAG) throw new Error("公钥文件的第一个包不是公钥");
  if (body.length !== length || length > MAX_FINGERPRINTED_LENGTH) {
    throw new Error("公钥文件不完整");
  }
  if (body[0] !== KEY_VERSION_4) throw new Error(`只认 v4 密钥，这个文件里是 v${body[0]}`);
  const header = Buffer.from([FINGERPRINT_PREFIX, length >> 8, length & 0xff]);
  return createHash(FINGERPRINT_HASH).update(header).update(body).digest("hex").toUpperCase();
}

/**
 * 在 PATH 里找一个工具的完整路径，找不到返回 null。isExecutable(文件) 由调用方给（这里不读盘）。
 * PATH 里的空项和相对目录不算：那是「当前目录」，签名工具不能从那里来。
 */
export function findOnPath(name, pathText, isExecutable) {
  for (const dir of (pathText ?? "").split(path.posix.delimiter)) {
    if (!path.posix.isAbsolute(dir)) continue;
    const file = path.posix.join(dir, name);
    if (isExecutable(file)) return file;
  }
  return null;
}

/**
 * rpmsign 要的几个宏。gpg 的路径明着给：rpm 自带的配置里写的那个路径在有的发行版上并不存在
 * （Ubuntu 24.04 写的是 /usr/bin/gpg2），而且导入、签 deb、签 rpm 应当用同一个 gpg。
 * 钥匙环目录也明着给（_gpg_path）：这个宏有值时 rpmsign 拿它去设 GNUPGHOME，把调用方给的环境变量盖掉。
 * 用户的 ~/.rpmmacros 或系统的宏文件里要是定义过它，不在这里再定义一次，签名就会去用那个目录。
 */
export function rpmSignDefines(fingerprint, gpgPath, keyringDir) {
  return [
    `__gpg ${gpgPath}`,
    `_gpg_path ${keyringDir}`,
    `_gpg_name ${fingerprint}`,
    `_gpg_digest_algo ${SIGN_DIGEST.toLowerCase()}`,
  ];
}

/** 给人看的写法：四位一组。 */
export function formatFingerprint(fingerprint) {
  const groups = [];
  for (let i = 0; i < fingerprint.length; i += FINGERPRINT_GROUP) {
    groups.push(fingerprint.slice(i, i + FINGERPRINT_GROUP));
  }
  return groups.join(" ");
}

/**
 * 一个签名产物目录为什么算演练的产物；是用发布密钥签出来的就返回 null。
 * hasNote：目录里有没有演练标记文件；keyArmor：目录里随产物放的那份公钥的全文，没有这个文件给 null。
 * 标记文件可能被删掉或者拷漏，所以再对一遍公钥：不是发布公钥、读不出来、不在，都按演练算。
 * 这只是防拿错目录，不验 GPG 签名。
 */
export function rehearsalReason(hasNote, keyArmor) {
  if (hasNote) return `里面有 ${REHEARSAL_NOTE_NAME}`;
  if (keyArmor === null) return `里面没有公钥文件 ${PUBLISHED_KEY_NAME}`;
  let fingerprint;
  try {
    fingerprint = armoredKeyFingerprint(keyArmor);
  } catch (err) {
    return `里面的 ${PUBLISHED_KEY_NAME} 读不出指纹（${err.message}）`;
  }
  if (fingerprint !== RELEASE_KEY_FINGERPRINT) {
    return `里面的 ${PUBLISHED_KEY_NAME} 不是发布公钥（指纹 ${formatFingerprint(fingerprint)}）`;
  }
  return null;
}

/** `gpg --with-colons --list-secret-keys` 的输出里各把主钥的指纹。 */
export function secretKeyFingerprints(colonsText) {
  const found = [];
  let afterPrimary = false;
  for (const line of colonsText.split(/\r?\n/)) {
    const fields = line.split(":");
    if (fields[0] === "fpr" && afterPrimary) found.push(fields[9]);
    afterPrimary = fields[0] === "sec";
  }
  return found;
}

const SECRET_KEY_RECORDS = ["sec", "ssb"];
const OTHER_KEY_RECORDS = ["pub", "sub", "uid", "uat"];

/**
 * `gpg --with-colons --with-keygrip --list-secret-keys` 的输出里，主钥和各把子钥的 keygrip（预置口令按它认）。
 * 每把钥匙的 grp 行紧跟在它自己的 sec/ssb 和 fpr 行后面。
 */
export function secretKeygrips(colonsText) {
  const found = [];
  let owner = false;
  for (const line of colonsText.split(/\r?\n/)) {
    const fields = line.split(":");
    if (SECRET_KEY_RECORDS.includes(fields[0])) owner = true;
    else if (OTHER_KEY_RECORDS.includes(fields[0])) owner = false;
    else if (fields[0] === "grp" && owner && fields[9]) {
      found.push(fields[9]);
      owner = false;
    }
  }
  return found;
}

/**
 * 从标准输入读到的一行（不含换行）变成口令：去掉结尾的回车（Windows 那边管道送来的是 CRLF）。
 * 空的、超长的不收；报错里不带内容。返回新的 Buffer，传进来的那份由调用方清零。
 */
export function passphraseFromBytes(bytes) {
  let length = bytes.length;
  if (length > 0 && bytes[length - 1] === CARRIAGE_RETURN) length -= 1;
  if (length === 0) throw new Error("标准输入的第一行是空的：没有收到口令");
  if (length > MAX_PASSPHRASE_BYTES) {
    throw new Error(`口令超过 ${MAX_PASSPHRASE_BYTES} 字节，gpg-preset-passphrase 收不下`);
  }
  return Buffer.from(bytes.subarray(0, length));
}

/** SHA256SUMS 的内容：一行一个「校验值、两个空格、文件名」，按文件名排序，`sha256sum -c` 直接能用。 */
export function checksumsText(entries) {
  return [...entries]
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((entry) => `${entry.sha256}  ${entry.name}\n`)
    .join("");
}

const CHECKSUM_LINE = /^([0-9a-f]{64}) {2}(\S.*)$/;

/** checksumsText 的反过程：文件名到校验值。格式不对的行不收，调用方会当成「清单里没有这个文件」。 */
export function parseChecksums(text) {
  const entries = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = CHECKSUM_LINE.exec(line);
    if (match) entries.set(match[2], match[1]);
  }
  return entries;
}

const STATUS_PREFIX = "[GNUPG:] ";
const STATUS_VALID = "VALIDSIG";
/** VALIDSIG 一行里主钥指纹的位置（关键字之后第 10 个）。 */
const STATUS_PRIMARY_FIELD = 10;
const STATUS_BAD = ["BADSIG", "ERRSIG", "EXPSIG", "EXPKEYSIG", "REVKEYSIG"];

/**
 * `gpg --status-fd 1 --verify` 的状态输出是不是「expected 这把钥匙签的、验证通过」。
 * 返回问题清单，空的就是通过。
 */
export function detachedSignatureProblems(statusText, expected) {
  const records = statusText
    .split(/\r?\n/)
    .filter((line) => line.startsWith(STATUS_PREFIX))
    .map((line) => line.slice(STATUS_PREFIX.length).split(" "));
  const bad = records.filter((fields) => STATUS_BAD.includes(fields[0])).map((fields) => fields[0]);
  if (bad.length > 0) return [`签名没有通过验证（${bad.join("、")}）`];
  const signers = records
    .filter((fields) => fields[0] === STATUS_VALID)
    .map((fields) => fields[STATUS_PRIMARY_FIELD]);
  if (signers.length === 0) return ["没有验证通过的签名"];
  const others = signers.filter((signer) => signer !== expected);
  return others.length > 0 ? [`签名不是这把钥匙出的，而是 ${others.join("、")}`] : [];
}

const RPM_SIGNATURE_LINE = /signature, key (?:id )?([0-9a-f]+): (.+)$/i;
const RPM_OK = "OK";

/**
 * `rpmkeys --checksig -v` 的输出是不是「带着 expected 这把钥匙的签名、全部通过」。
 * 输出里钥匙只写末尾若干位（各版本 rpm 写的位数不一样），所以按指纹的结尾比。
 */
export function rpmSignatureProblems(checksigText, expected) {
  const lines = checksigText.split(/\r?\n/).map((line) => line.trim());
  const signatures = lines.map((line) => RPM_SIGNATURE_LINE.exec(line)).filter(Boolean);
  if (signatures.length === 0) return ["rpm 里没有签名"];
  const problems = [];
  for (const [line, keyId, verdict] of signatures) {
    if (verdict !== RPM_OK) problems.push(`签名没有通过验证：${line}`);
    else if (!expected.toLowerCase().endsWith(keyId.toLowerCase())) {
      problems.push(`签名不是这把钥匙出的：${line}`);
    }
  }
  const failedDigests = lines.filter((line) => /digest: /i.test(line) && !line.endsWith(RPM_OK));
  return [...problems, ...failedDigests.map((line) => `校验值不对：${line}`)];
}

/** /proc/mounts 的内容里，dir 所在的那个挂载点是什么文件系统；找不到返回 null。 */
export function filesystemOf(mountsText, dir) {
  let best = null;
  for (const line of mountsText.split("\n")) {
    const [, mountPoint, type] = line.split(" ");
    if (!mountPoint) continue;
    const inside = dir === mountPoint || dir.startsWith(mountPoint.replace(/\/?$/, "/"));
    if (inside && (!best || mountPoint.length > best.mountPoint.length)) {
      best = { mountPoint, type };
    }
  }
  return best ? best.type : null;
}

export function markerText(workDir) {
  return `${MARKER_MAGIC}\n${workDir}\n`;
}

/**
 * workDir 是不是本脚本建的那种临时目录；不是就不许删。返回拒绝的原因，空的才可以删。
 * marker 是目录里标记文件的内容（读不到传 null）。
 */
export function workDirProblems(workDir, runtimeDir, marker) {
  // resolve 对绝对路径不看当前目录，只做规范化（去掉 ..、多余的和结尾的斜杠）；相对路径会变样，所以也在这里挡住。
  if (path.posix.resolve(workDir) !== workDir) return [`不是规范的绝对路径：${workDir}`];
  if (!runtimeDir || path.posix.dirname(workDir) !== path.posix.resolve(runtimeDir)) {
    return [`不在内存目录 ${runtimeDir} 的第一层：${workDir}`];
  }
  if (!path.posix.basename(workDir).startsWith(WORK_DIR_PREFIX)) {
    return [`名字不是 ${WORK_DIR_PREFIX} 开头：${workDir}`];
  }
  if (marker !== markerText(workDir)) {
    return [`里面没有本脚本放的标记文件，或者标记对不上：${workDir}`];
  }
  return [];
}

/**
 * 内存目录第一层的名字里，哪些是本脚本的临时目录。开始签名之前应当一个都没有：
 * 有，就是上一次没走到收尾留下的（里面可能还有私钥），或者另一次签名正在跑。
 */
export function leftoverWorkDirs(names) {
  return names.filter((name) => name.startsWith(WORK_DIR_PREFIX)).sort();
}

/**
 * 前后两份名字清单差在哪：后一份多出来的、少掉的，各自排好序；一样时两个都是空的。
 * 收尾查 ~/.gnupg 时只说「不一样」不够：多出来的是一个 socket 还是一个钥匙文件，人要看到名字才能判断。
 */
export function listingDifference(before, after) {
  const [was, now] = [new Set(before), new Set(after)];
  return {
    added: [...now].filter((name) => !was.has(name)).sort(),
    removed: [...was].filter((name) => !now.has(name)).sort(),
  };
}

/** processes 是 [{ pid, argv }]（取自 /proc）；返回命令行里提到 workDir 的进程号。 */
export function processesUsing(processes, workDir) {
  const inside = `${workDir}/`;
  return processes
    .filter(({ argv }) =>
      argv.some((arg) => arg === workDir || arg.includes(inside) || arg.endsWith(`=${workDir}`)),
    )
    .map(({ pid }) => pid);
}

/**
 * 用发布密钥时这次运行合不合规矩：本人在机器前、在终端里。返回问题清单。
 * remotePassphrase 为真（带了 --remote-passphrase-stdin，用户 12-10 放开的远程签名）时不查这两条；
 * 那个模式自己要求标准输入不是终端（见 remoteModeProblems）。
 */
export function sessionProblems({ releaseKey, env, interactive, remotePassphrase = false }) {
  if (!releaseKey || remotePassphrase) return [];
  const remote = REMOTE_SESSION_ENV.filter((name) => env[name]);
  const problems = [];
  if (remote.length > 0) {
    problems.push(
      `这是远程登录的会话（${remote.join("、")}）：用发布密钥签名要本人在这台机器的桌面终端里运行`,
    );
  }
  if (!interactive) problems.push("标准输入不是终端：用发布密钥签名不能由别的程序代跑");
  return problems;
}

/**
 * 远程模式的前提：口令要从管道来（标准输入是终端时，读的时候会回显在屏幕上，不读）；
 * 收尾不能再问 yes（标准输入读完口令就关了），所以必须同时给 --confirm-remove-work-dir。返回问题清单。
 */
export function remoteModeProblems({ interactive, confirmRemove }) {
  const problems = [];
  if (interactive) problems.push("远程模式的口令要经管道给，标准输入是终端时不读（会回显）");
  if (!confirmRemove) {
    problems.push(
      "远程模式要同时给 --confirm-remove-work-dir：标准输入读完口令就关了，收尾时没法再问 yes",
    );
  }
  return problems;
}

/**
 * 产物目录里各个文件的位置。terminal 是纯终端包 { deb, rpm }，这次不签纯终端包给 null。
 * 纯终端包和图形包放同一个目录、共用一份校验清单，只签 GPG：应用内更新的签名只给图形包出。
 */
export function outputPaths(outDir, debFile, rpmFile, terminal = null) {
  const debIn = (file) => {
    const deb = path.join(outDir, path.basename(file));
    return { deb, debSignature: `${deb}${SIGNATURE_SUFFIX}` };
  };
  const checksums = path.join(outDir, CHECKSUMS_NAME);
  return {
    ...debIn(debFile),
    rpm: path.join(outDir, path.basename(rpmFile)),
    terminal: terminal && {
      ...debIn(terminal.deb),
      rpm: path.join(outDir, path.basename(terminal.rpm)),
    },
    checksums,
    checksumsSignature: `${checksums}${SIGNATURE_SUFFIX}`,
    publicKey: path.join(outDir, PUBLISHED_KEY_NAME),
    rehearsalNote: path.join(outDir, REHEARSAL_NOTE_NAME),
  };
}

/**
 * 文件名认包的规则，和管理端批量上传用的一致：纯终端包 stabledge-tui 加 - 或 _ 开头；
 * 图形 deb 是 stabledge_ 开头，图形 rpm 是 stabledge- 加数字开头。
 */
export const PACKAGE_NAME_RULES = Object.freeze({
  deb: /^stabledge_.*\.deb$/,
  rpm: /^stabledge-[0-9].*\.rpm$/,
  terminalDeb: /^stabledge-tui_.*\.deb$/,
  terminalRpm: /^stabledge-tui-.*\.rpm$/,
});
const PACKAGE_WHAT = Object.freeze({
  deb: "图形 deb",
  rpm: "图形 rpm",
  terminalDeb: "纯终端 deb",
  terminalRpm: "纯终端 rpm",
});

/**
 * 给的几个包按文件名是不是各就各位：files 是 { deb, rpm, terminalDeb?, terminalRpm? }（路径）。
 * 放错了位置的包后面会被出更新签名、登成错的角色，所以签之前就拦。返回问题清单。
 */
export function packageNameProblems(files) {
  const problems = [];
  for (const [slot, file] of Object.entries(files)) {
    if (!file) continue;
    const name = path.basename(file);
    if (!PACKAGE_NAME_RULES[slot].test(name)) {
      problems.push(`${name} 看文件名不是${PACKAGE_WHAT[slot]}`);
    }
  }
  if (Boolean(files.terminalDeb) !== Boolean(files.terminalRpm)) {
    problems.push("纯终端的 deb、rpm 要一起给，或者都不给");
  }
  return problems;
}
