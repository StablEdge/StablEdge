/**
 * 首版更新安装小程序（src-tauri/update-helper）对以后每一个包的要求里，光看包文件就能查的几条。
 * 装新包的是用户机器里旧版本带的小程序，它拒收的包应用内更新就装不上，所以出包时先照它的规矩查：
 *
 * - 包文件不超过它肯收的上限；
 * - 包里写了安装后大小（它拿这个数看磁盘够不够，读不到就不装）；
 * - rpm 的 epoch 没有或是 0；
 * - 装它不需要卸掉别的包（它给 apt 的命令带 --no-remove）。纯终端包例外：它必须声明和图形包冲突
 *   （两个包装的是同一批路径），而且只许声明这一个。
 *
 * 版本号的写法在 version-rule.mjs，包名和架构在 package-core.mjs 的 checkMetadata。
 * 纯逻辑，不碰文件系统、不起子进程。
 */
import { formatMiB } from "./runtimes-core.mjs";

/** 和 src-tauri/update-helper/src/constants.rs 的 MAX_PACKAGE_BYTES 是同一个数，改要两边一起改。 */
export const MAX_PACKAGE_BYTES = 2 * 1024 ** 3;

const DEB_SIZE_FIELD = "Installed-Size";
/** 两种包里名字相同的那一种声明；包型要求的冲突写在这一栏。 */
const CONFLICTS_FIELD = "Conflicts";
/** deb 里会让 apt 卸掉别的包的两种声明。 */
const DEB_REMOVAL_FIELDS = [CONFLICTS_FIELD, "Breaks"];
/** EPOCHNUM 在包没写 epoch 时打 0；EPOCH 那时打的是 (none) 这几个字（11-23 在 Fedora 43～45 上实测）。 */
const RPM_EPOCH_TAG = "EPOCHNUM";
/**
 * 小程序读的是 LONGSIZE（src-tauri/update-helper/src/constants_cmd.rs 的查询格式），这里查同一个：
 * SIZE 在 4 GiB 以上的包里没有，两个字段不保证同有同无。
 */
const RPM_SIZE_TAG = "LONGSIZE";
const RPM_FACT_TAGS = [RPM_EPOCH_TAG, RPM_SIZE_TAG];
const RPM_FACT_SEP = "\u001f";
/** rpm 里会让 dnf 卸掉别的包的两种声明 → 查它的命令行开关。 */
export const RPM_REMOVAL_QUERIES = { [CONFLICTS_FIELD]: "--conflicts", Obsoletes: "--obsoletes" };
const NO_EPOCH = "0";
const POSITIVE_INTEGER = /^[1-9]\d*$/;

/** 交给 `rpm -qp --qf` 的查询格式。 */
export function rpmFactsQuery() {
  return RPM_FACT_TAGS.map((tag) => `%{${tag}}`).join(RPM_FACT_SEP);
}

/** fields 是 parseDebFields 的结果。deb 的 epoch 写在版本号里，由版本号规则去拦。 */
export function debUpdaterFacts(fields) {
  return {
    sizeField: DEB_SIZE_FIELD,
    installedSize: fields[DEB_SIZE_FIELD] ?? "",
    epoch: null,
    removals: Object.fromEntries(DEB_REMOVAL_FIELDS.map((name) => [name, fields[name] ?? ""])),
  };
}

/** factsText 是 rpmFactsQuery() 的输出；removalTexts 是 { 声明名: 对应查询的输出 }。 */
export function rpmUpdaterFacts(factsText, removalTexts) {
  const [epoch = "", installedSize = ""] = String(factsText ?? "").split(RPM_FACT_SEP);
  return {
    sizeField: RPM_SIZE_TAG,
    installedSize: installedSize.trim(),
    epoch,
    removals: Object.fromEntries(
      Object.keys(RPM_REMOVAL_QUERIES).map((name) => [name, removalTexts[name] ?? ""]),
    ),
  };
}

/** 声明里的包名：deb 用逗号隔开，rpm 一行一条，名字后面可能跟着版本约束。并存检查（check-coexist.mjs）也用。 */
export function declaredNames(value) {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim().split(/\s+/, 1)[0])
    .filter(Boolean);
}

/**
 * 小程序会拒收这个包的理由；fileBytes 是包文件的大小。
 * conflicts 是这种包型必须声明冲突的包名（package-flavor.mjs），正好这几个；不给就是什么都不许声明。
 */
export function updaterFailures(facts, fileBytes, conflicts = []) {
  const failures = [];
  if (fileBytes > MAX_PACKAGE_BYTES) {
    failures.push(
      `包文件有 ${formatMiB(fileBytes)}，超过更新安装小程序肯收的上限 ${formatMiB(MAX_PACKAGE_BYTES)}`,
    );
  }
  if (!POSITIVE_INTEGER.test(facts.installedSize)) {
    failures.push(
      `包里没有写安装后大小（${facts.sizeField} 是 "${facts.installedSize}"）：更新安装小程序读不到就不装`,
    );
  }
  if (facts.epoch !== null && facts.epoch !== NO_EPOCH) {
    failures.push(`epoch 是 "${facts.epoch}"，应该没有或是 0：更新安装小程序不收带 epoch 的包`);
  }
  for (const [name, value] of Object.entries(facts.removals)) {
    const declared = value
      .trim()
      .split(/\s*\n\s*/)
      .filter(Boolean)
      .join("；");
    if (name === CONFLICTS_FIELD && conflicts.length > 0) {
      const names = declaredNames(value);
      if (names.length !== conflicts.length || !conflicts.every((one) => names.includes(one))) {
        failures.push(
          `${name} 是 "${declared}"，应正好是 ${conflicts.join(", ")}：这种包和它装的是同一批路径，不能同时装`,
        );
      }
    } else if (declared !== "") {
      failures.push(`包声明了 ${name}（${declared}）：装它可能要卸掉别的包，应用内更新不允许`);
    }
  }
  return failures;
}
