/**
 * Linux 包的版本号规则。出包开头（build-packages）、包检查（check-package）、登记发布之前
 * （register-release）用的是这里的同一条，不各写一份。
 *
 * 规则是冻结的：装新包的是用户机器里旧版本带的更新安装小程序，首版认什么写法，以后每个包就
 * 只能用什么写法。小程序那边的实现在 src-tauri/update-helper/src/version.rs，两边读同一份
 * 用例（VERSION_CASES_FILE）；要改规则先改那份用例，而且只能加、不能改已有用例的期望结果。
 *
 * - 版本号正好三段数字，用点隔开，每段不带前导 0（单个 0 可以），最多 9 位；
 * - 修订号是 1～2147483647 的整数，不带前导 0；
 * - 不认预发布后缀、epoch、+、~，也不认任何空白和全角数字。
 *
 * 纯函数，不读文件，任何平台都能测。
 */

/** 两边共用的用例文件，相对仓库根。 */
export const VERSION_CASES_FILE = "src-tauri/update-helper/tests/version-cases.txt";

const SEGMENT_COUNT = 3;
const SEGMENT_SEPARATOR = ".";
const SEGMENT_MAX_DIGITS = 9;
const REVISION_MAX_DIGITS = 10;
export const REVISION_MAX = 2_147_483_647;
/** deb 把修订号接在版本号后面用的那个字符：0.4.5-2。 */
export const DEB_REVISION_SEPARATOR = "-";

/** 不带前导 0 的十进制数字串，最多 maxDigits 位。\d 在这里只认 0～9，全角数字过不了。 */
const plainNumber = (maxDigits) => `(?:0|[1-9]\\d{0,${maxDigits - 1}})`;
const VERSION_PATTERN = new RegExp(
  `^${Array(SEGMENT_COUNT).fill(plainNumber(SEGMENT_MAX_DIGITS)).join(`\\${SEGMENT_SEPARATOR}`)}$`,
);
const REVISION_PATTERN = new RegExp(`^${plainNumber(REVISION_MAX_DIGITS)}$`);
const REVISION_MIN = 1;

/** 版本号不合规则时说明哪里不对，合规则返回 null。 */
export function versionProblem(version) {
  if (typeof version === "string" && VERSION_PATTERN.test(version)) return null;
  return (
    `版本号 ${JSON.stringify(version)} 不是三段数字（如 0.4.5）：每段最多 ${SEGMENT_MAX_DIGITS} 位、` +
    "不带前导 0，不能有预发布后缀、+、~、空白"
  );
}

/** 修订号不合规则时说明哪里不对，合规则返回 null。 */
export function revisionProblem(revision) {
  const inRange =
    typeof revision === "string" &&
    REVISION_PATTERN.test(revision) &&
    Number(revision) >= REVISION_MIN &&
    Number(revision) <= REVISION_MAX;
  if (inRange) return null;
  return `修订号 ${JSON.stringify(revision)} 不是 ${REVISION_MIN}～${REVISION_MAX} 的整数（不带前导 0）`;
}

/** 版本号、修订号两样一起查，返回不合格项的文字列表。 */
export function releaseVersionProblems(version, revision) {
  return [versionProblem(version), revisionProblem(revision)].filter((problem) => problem !== null);
}

/**
 * deb 包上带的版本（「版本号-修订号」）合不合规则。只在第一个分隔符处分开，后半段必须整个是
 * 修订号，和小程序的做法一样，所以 0.4.5-beta.1-2、0.4.5--2 都过不了。
 */
export function debVersionProblem(text) {
  const at = typeof text === "string" ? text.indexOf(DEB_REVISION_SEPARATOR) : -1;
  if (at < 0) return `版本 ${JSON.stringify(text)} 没有带修订号（应为 版本号-修订号）`;
  const revision = text.slice(at + DEB_REVISION_SEPARATOR.length);
  return versionProblem(text.slice(0, at)) ?? revisionProblem(revision);
}
