/**
 * check-package 的纯逻辑：解析 dpkg-deb / tar / rpm 的输出，按规则给出不合格项。
 * 不碰文件系统、不起子进程，方便在任何平台上测。
 */
import {
  ALLOWED_ENTRY_TYPES,
  ALLOWED_WINDOWS_PROGRAMS,
  ANY_EXEC_BITS,
  BIN_DIR,
  DEB_ALTERNATIVE_JOIN,
  DEB_FIELD,
  ENTRY_TYPE,
  FILE_TYPE_BITS,
  FILE_TYPE_MASK,
  FORBIDDEN_MODE_BITS,
  INSTALL_PREFIX,
  MAX_INSTALLED_BYTES,
  MAX_LISTED_PATHS,
  MIN_INSTALLED_BYTES,
  OCTAL,
  PERMISSION_MASK,
  PKG_ARCH,
  PKG_HOMEPAGE,
  PKG_KIND,
  PKG_LICENSE,
  PKG_MAINTAINER,
  PLACEHOLDER_ONLY_FILE,
  PLACEHOLDER_TEXTS,
  ROOT_OWNER_NAMES,
  RPM_FIELD_SEP,
  RPM_INFO_SEP,
  RPM_INFO_TAGS,
  RPM_NO_CAPS,
  SOURCE_LAYOUT_PATTERN,
  TAR_HARDLINK_MARK,
  TAR_LINE_PATTERN,
  TAR_LINK_ARROW,
  TAR_TYPE_CHARS,
  WINDOWS_PROGRAM_PATTERN,
} from "./package-constants.mjs";
import { DESKTOP_SPEC, within } from "./package-flavor.mjs";
import { LINE_FEED } from "./runtimes-constants.mjs";
import { formatMiB } from "./runtimes-core.mjs";
import {
  DEB_REVISION_SEPARATOR,
  debVersionProblem,
  revisionProblem,
  versionProblem,
} from "./version-rule.mjs";

const PERM_TRIPLETS = 3;
const PERM_TRIPLET_BITS = 3;
const READ_BIT = 4;
const WRITE_BIT = 2;
const EXEC_BIT = 1;
/** 第三位除了 x 还可能是特权位：小写表示同时有执行位，大写表示没有。 */
const SPECIAL_CHARS = { s: true, t: true, S: false, T: false };
/** 三组权限各自的特权位：属主 setuid、属组 setgid、其他人 sticky。 */
const SPECIAL_BITS = [0o4000, 0o2000, 0o1000];

function nonEmptyLines(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "");
}

/** "-rwxr-sr-x" 这样的权限串 → 数字权限（含特权位）。第一个字符是类型，不参与。 */
export function permStringToMode(perm) {
  let mode = 0;
  for (let group = 0; group < PERM_TRIPLETS; group += 1) {
    const [r, w, x] = perm.slice(
      1 + group * PERM_TRIPLET_BITS,
      1 + (group + 1) * PERM_TRIPLET_BITS,
    );
    const special = Object.hasOwn(SPECIAL_CHARS, x);
    const exec = special ? SPECIAL_CHARS[x] : x === "x";
    const bits = (r === "r" ? READ_BIT : 0) | (w === "w" ? WRITE_BIT : 0) | (exec ? EXEC_BIT : 0);
    mode |= bits << ((PERM_TRIPLETS - 1 - group) * PERM_TRIPLET_BITS);
    if (special) mode |= SPECIAL_BITS[group];
  }
  return mode;
}

function normalizePath(raw) {
  const trimmed = raw.replace(/^\.?\/*/, "").replace(/\/+$/, "");
  return `/${trimmed}`;
}

/** `dpkg-deb --fsys-tarfile x.deb | tar --numeric-owner -tvf -` 的输出 → 条目列表。 */
export function parseTarListing(text) {
  return nonEmptyLines(text).map((line) => {
    const match = TAR_LINE_PATTERN.exec(line);
    if (!match) throw new Error(`看不懂的 tar 清单行：${line}`);
    const [, perm, owner, group, size, rest] = match;
    const hardlink = rest.includes(TAR_HARDLINK_MARK);
    const type = hardlink ? ENTRY_TYPE.OTHER : (TAR_TYPE_CHARS[perm[0]] ?? ENTRY_TYPE.OTHER);
    const arrow = type === ENTRY_TYPE.LINK ? rest.indexOf(TAR_LINK_ARROW) : -1;
    const name = arrow >= 0 ? rest.slice(0, arrow) : rest.split(TAR_HARDLINK_MARK, 1)[0];
    return {
      path: normalizePath(name),
      type,
      mode: permStringToMode(perm),
      owner,
      group,
      size: Number(size),
      link: arrow >= 0 ? rest.slice(arrow + TAR_LINK_ARROW.length) : "",
    };
  });
}

/** `rpm -qp --qf '[<RPM_FILE_QUERY>\n]'` 的输出 → 条目列表。 */
export function parseRpmListing(text) {
  return nonEmptyLines(text).map((line) => {
    const [rawMode, owner, group, size, caps, name, link = ""] = line.split(RPM_FIELD_SEP);
    const mode = Number.parseInt(rawMode, OCTAL);
    if (!Number.isInteger(mode) || name === undefined) {
      throw new Error(`看不懂的 rpm 清单行：${line}`);
    }
    return {
      path: normalizePath(name),
      type: FILE_TYPE_BITS[mode & FILE_TYPE_MASK] ?? ENTRY_TYPE.OTHER,
      mode: mode & PERMISSION_MASK,
      owner,
      group,
      size: Number(size),
      caps: RPM_NO_CAPS.includes(caps) ? "" : caps,
      link,
    };
  });
}

/** `dpkg-deb -f x.deb` 的输出 → { 字段名: 值 }；续行（行首空格）接在上一个字段后面。 */
export function parseDebFields(text) {
  const fields = {};
  let current = null;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (/^\s/.test(line)) {
      if (current) fields[current] += `${LINE_FEED}${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    current = line.slice(0, colon);
    fields[current] = line.slice(colon + 1).trim();
  }
  return fields;
}

/** "a (>= 1), b | c" → ["a", "b | c"]：一条依赖一项，只取名字不比版本，可替换的名字按原顺序留着。 */
export function dependencyClauses(text, separator) {
  const nameOf = (item) => item.trim().split(/\s+/, 1)[0];
  return String(text ?? "")
    .split(separator)
    .map((item) => item.split("|").map(nameOf).filter(Boolean).join(DEB_ALTERNATIVE_JOIN))
    .filter(Boolean);
}

export function debMetadata(fieldsText) {
  const fields = parseDebFields(fieldsText);
  const [summary = "", ...rest] = (fields[DEB_FIELD.DESCRIPTION] ?? "").split(LINE_FEED);
  return {
    kind: PKG_KIND.DEB,
    name: fields[DEB_FIELD.PACKAGE] ?? "",
    version: fields[DEB_FIELD.VERSION] ?? "",
    arch: fields[DEB_FIELD.ARCH] ?? "",
    maintainer: fields[DEB_FIELD.MAINTAINER] ?? "",
    homepage: fields[DEB_FIELD.HOMEPAGE] ?? "",
    depends: dependencyClauses(fields[DEB_FIELD.DEPENDS], ","),
    recommends: dependencyClauses(fields[DEB_FIELD.RECOMMENDS], ","),
    summary,
    description: rest.join(LINE_FEED),
  };
}

export function rpmInfoQuery() {
  return RPM_INFO_TAGS.map((tag) => `%{${tag}}`).join(RPM_INFO_SEP);
}

/** rpm 查依赖的输出一行一条，名字后面可能跟着版本约束：只取名字。 */
function rpmDependencyNames(text) {
  return nonEmptyLines(text).map((line) => line.trim().split(/\s+/, 1)[0]);
}

/**
 * infoText 是 rpmInfoQuery() 的输出，requiresText、recommendsText 是 `rpm -qp --requires`、
 * `rpm -qp --recommends` 的输出（一行一条；没有推荐依赖时后一个是空的）。
 */
export function rpmMetadata(infoText, requiresText, recommendsText) {
  // 后面补的空串：输出段数不够时，缺的字段按空算，交给 checkMetadata 去报。
  const [name, version, release, arch, summary, license, homepage, description] = [
    ...String(infoText ?? "").split(RPM_INFO_SEP),
    ...RPM_INFO_TAGS.map(() => ""),
  ];
  return {
    kind: PKG_KIND.RPM,
    name,
    version,
    release,
    arch,
    depends: rpmDependencyNames(requiresText),
    recommends: rpmDependencyNames(recommendsText),
    summary: summary.trim(),
    license: license.trim(),
    homepage: homepage.trim(),
    description: description.trim(),
  };
}

function hasPlaceholder(text) {
  const value = String(text ?? "").trim();
  return value === "" || PLACEHOLDER_TEXTS.some((mark) => value.includes(mark));
}

/**
 * 包上带的版本、修订号必须正好是期望的那一对；对上以后再拿包自己的写法过一遍规则：
 * 更新安装小程序读到的就是这几样，它认不出的包用户那边装不上。
 */
function versionFailure(meta, expectedVersion, revision) {
  if (meta.kind === PKG_KIND.RPM) {
    if (meta.version !== expectedVersion) return `版本是 ${meta.version}，应为 ${expectedVersion}`;
    if (meta.release !== revision) return `release 是 "${meta.release}"，应为修订号 ${revision}`;
    return versionProblem(meta.version) ?? revisionProblem(meta.release);
  }
  const wanted = `${expectedVersion}${DEB_REVISION_SEPARATOR}${revision}`;
  if (meta.version !== wanted) return `版本是 ${meta.version}，应为 ${wanted}`;
  return debVersionProblem(meta.version);
}

/**
 * 包的名称、版本、架构、维护者、依赖、推荐依赖、说明、许可、主页是否合格；返回不合格项的文字列表。
 * revision 是期望的修订号（字符串），两种包都必须带着它；deb 不带修订号不再放行。
 * spec 是这种包型的期望值（package-flavor.mjs），不给就按图形包查。
 */
export function checkMetadata(meta, expectedVersion, revision, spec = DESKTOP_SPEC) {
  const failures = [];
  if (meta.name !== spec.name) failures.push(`包名是 "${meta.name}"，应为 ${spec.name}`);
  const version = versionFailure(meta, expectedVersion, revision);
  if (version) failures.push(version);
  if (meta.arch !== PKG_ARCH[meta.kind]) {
    failures.push(`架构是 "${meta.arch}"，应为 ${PKG_ARCH[meta.kind]}`);
  }
  if (meta.kind === PKG_KIND.DEB && meta.maintainer !== PKG_MAINTAINER) {
    failures.push(
      `维护者是 "${meta.maintainer}"，应为 "${PKG_MAINTAINER}"（占位或没带 Linux 配置）`,
    );
  }
  const missing = spec.requiredDepends[meta.kind].filter((dep) => !meta.depends.includes(dep));
  if (missing.length > 0) failures.push(`依赖里缺：${missing.join(", ")}`);
  const recommended = meta.recommends ?? [];
  const unlisted = spec.requiredRecommends[meta.kind].filter((dep) => !recommended.includes(dep));
  if (unlisted.length > 0) failures.push(`推荐依赖里缺：${unlisted.join(", ")}`);
  if (spec.recommendsExact) {
    const extra = recommended.filter((dep) => !spec.requiredRecommends[meta.kind].includes(dep));
    if (extra.length > 0) {
      failures.push(`推荐依赖里多了：${extra.join(", ")}（${spec.label}包的推荐依赖是单独列的）`);
    }
  }
  if (meta.summary !== spec.summary) {
    failures.push(`摘要是 "${meta.summary}"，应为 "${spec.summary}"（占位或没带 Linux 配置）`);
  }
  if (hasPlaceholder(meta.description)) {
    failures.push(`产品说明是空的或占位："${meta.description}"`);
  }
  if (meta.kind === PKG_KIND.RPM && meta.license !== PKG_LICENSE) {
    failures.push(`License 是 "${meta.license}"，应为 "${PKG_LICENSE}"（Linux 配置没带或对不上）`);
  }
  if (meta.homepage !== PKG_HOMEPAGE) {
    failures.push(`主页是 "${meta.homepage}"，应为 "${PKG_HOMEPAGE}"（Linux 配置没带或对不上）`);
  }
  return failures;
}

function listed(entries) {
  const shown = entries.slice(0, MAX_LISTED_PATHS).map((entry) => entry.path);
  const more = entries.length > shown.length ? ` 等 ${entries.length} 个` : "";
  return `${shown.join(", ")}${more}`;
}

function insideAllowedRoot(entry, roots) {
  if (roots.some((root) => entry.path.startsWith(root))) return true;
  // 清单里会单独列出上层目录（/usr、/usr/lib …），它们是允许位置的祖先，不算越界。
  const asDir = entry.path === "/" ? "/" : `${entry.path}/`;
  return entry.type === ENTRY_TYPE.DIR && roots.some((root) => root.startsWith(asDir));
}

function placeholderOnlyDirs(entries) {
  const prefix = `${INSTALL_PREFIX}/`;
  const filesByTop = new Map();
  for (const entry of entries) {
    if (entry.type === ENTRY_TYPE.DIR || !entry.path.startsWith(prefix)) continue;
    const [top, ...rest] = entry.path.slice(prefix.length).split("/");
    if (rest.length === 0) continue;
    filesByTop.set(top, [...(filesByTop.get(top) ?? []), rest.join("/")]);
  }
  return [...filesByTop]
    .filter(([, files]) => files.every((file) => file === PLACEHOLDER_ONLY_FILE))
    .map(([top]) => `${prefix}${top}`);
}

function requiredFailures(entries, spec) {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const failures = [];
  for (const file of [...spec.requiredExecutables, ...spec.requiredFiles]) {
    const entry = byPath.get(file);
    if (!entry || entry.type !== ENTRY_TYPE.FILE) {
      failures.push(`缺文件：${file}`);
    } else if (
      spec.requiredExecutables.includes(file) &&
      (entry.mode & ANY_EXEC_BITS) !== ANY_EXEC_BITS
    ) {
      failures.push(`没有可执行权限：${file}（权限 ${entry.mode.toString(OCTAL)}）`);
    }
  }
  for (const [link, target] of Object.entries(spec.binLinks)) {
    const entry = byPath.get(link);
    if (!entry || entry.type !== ENTRY_TYPE.LINK) {
      failures.push(`缺软链：${link} → ${target}`);
    } else if (entry.link !== target) {
      failures.push(`软链 ${link} 指向 "${entry.link}"，应为 ${target}`);
    }
  }
  return failures;
}

function isForbidden(entry, spec) {
  return spec.forbiddenPaths.some((root) => within(entry.path, root));
}

/** 这种包型登记了的软链放行（指向对不对在 requiredFailures 查），其余只许普通文件和目录。 */
function allowedType(entry, spec) {
  if (ALLOWED_ENTRY_TYPES.includes(entry.type)) return true;
  return entry.type === ENTRY_TYPE.LINK && Object.hasOwn(spec.binLinks, entry.path);
}

/**
 * 包内文件的类型、属主、权限、位置、必备文件、占位目录、总大小；返回 { failures, installedBytes }。
 * spec 是这种包型的期望值（package-flavor.mjs），不给就按图形包查。
 */
export function checkEntries(entries, spec = DESKTOP_SPEC) {
  const failures = [];
  const rules = [
    ["不是普通文件或目录", (entry) => !allowedType(entry, spec)],
    [
      "属主不是 root",
      (entry) => !ROOT_OWNER_NAMES.includes(entry.owner) || !ROOT_OWNER_NAMES.includes(entry.group),
    ],
    [
      "同组或其他人可写，或带 setuid、setgid 位",
      (entry) => entry.type !== ENTRY_TYPE.LINK && (entry.mode & FORBIDDEN_MODE_BITS) !== 0,
    ],
    ["带特权能力（file capabilities）", (entry) => Boolean(entry.caps)],
    [
      `落在允许位置之外${spec.outsideNote}`,
      (entry) => !insideAllowedRoot(entry, spec.allowedRoots),
    ],
    ["仓库布局的 linux/ 目录进了包", (entry) => SOURCE_LAYOUT_PATTERN.test(entry.path)],
    // 下面两条报的是同一类问题，分开写是为了把「别的包型的程序混进来了」说清楚（Q-296）。
    [`不该进${spec.label}包的东西${spec.forbiddenNote}`, (entry) => isForbidden(entry, spec)],
    [
      `${BIN_DIR} 里多出的名字`,
      (entry) =>
        entry.type !== ENTRY_TYPE.DIR &&
        entry.path.startsWith(`${BIN_DIR}/`) &&
        !isForbidden(entry, spec) &&
        !spec.binPrograms.includes(entry.path) &&
        !Object.hasOwn(spec.binLinks, entry.path),
    ],
    [
      "Windows 程序（Linux 上用不了）",
      (entry) =>
        WINDOWS_PROGRAM_PATTERN.test(entry.path) &&
        !ALLOWED_WINDOWS_PROGRAMS.some((allowed) => allowed.test(entry.path)),
    ],
  ];
  for (const [label, isBad] of rules) {
    const bad = entries.filter(isBad);
    if (bad.length > 0) failures.push(`${label}：${listed(bad)}`);
  }
  failures.push(...requiredFailures(entries, spec));
  for (const dir of placeholderOnlyDirs(entries)) {
    failures.push(`目录里只有 ${PLACEHOLDER_ONLY_FILE} 占位，内容没准备或不该进包：${dir}`);
  }
  const installedBytes = entries
    .filter((entry) => entry.type === ENTRY_TYPE.FILE)
    .reduce((sum, entry) => sum + entry.size, 0);
  if (installedBytes > MAX_INSTALLED_BYTES) {
    failures.push(
      `装到磁盘上共 ${formatMiB(installedBytes)}，超过上限 ${formatMiB(MAX_INSTALLED_BYTES)}（多半是大文件出现了多份副本）`,
    );
  } else if (installedBytes < MIN_INSTALLED_BYTES) {
    failures.push(
      `装到磁盘上只有 ${formatMiB(installedBytes)}，低于下限 ${formatMiB(MIN_INSTALLED_BYTES)}（内置运行时或辅助程序可能没打进去）`,
    );
  }
  return { failures, installedBytes };
}
