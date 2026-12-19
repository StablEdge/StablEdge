/**
 * check-package 的纯逻辑之二：包里以 root 身份执行的安装脚本，必须和登记的一模一样。
 * deb 看控制区成员，rpm 看各阶段脚本和触发器。脚本要用的文件在 package-payload.mjs。
 * 不碰文件系统、不起子进程。
 */
import { DEB_CONTROL_BASE, RPM_HOOK_TAGS, RPM_INFO_SEP } from "./package-constants.mjs";

/**
 * 一处语句的开头：在行首，或接在 ; & | { ( ) then do else 之后。
 * 右括号是为 case 的分支加的（`abort-upgrade) exit 1 ;;`）；给 `$(…)` 收尾的右括号不算，见 closesSubstitution。
 */
const STATEMENT_START = String.raw`(?:^|[;&|{()]|\bthen\b|\bdo\b|\belse\b)\s*`;
const NEXT_WORD = String.raw`\b[ \t]*([^\s;})]*)`;
/** 以 keyword 开头的语句，带出它后面的那个词。 */
const statementPattern = (keyword) => new RegExp(`${STATEMENT_START}${keyword}${NEXT_WORD}`, "g");
const EXIT_STATEMENT = statementPattern("exit");
const EXEC_STATEMENT = statementPattern("exec");
/** exec 后面直接跟重定向（exec >file、exec 3>&1、exec 2>/dev/null）只是改当前脚本的输入输出，不换程序。 */
const REDIRECTION_WORD = /^(?:\d*[<>]|&>)/;
const SUCCESS_STATUS = "0";
const SUCCESS_EXIT = `exit ${SUCCESS_STATUS}`;
/** 「哪条命令失败就整个退出」的两种开法：set -e（可和别的字母连写）、set -o errexit；解释器那一行带 -e。 */
const ERREXIT_SETTING = /^\s*set\s+(?:-[A-Za-z]*e[A-Za-z]*\b|-o\s+errexit\b)/;
const ERREXIT_SHEBANG = /^#!.*\s-[A-Za-z]*e/;
const COMMENT_LINE = /^\s*#/;

/**
 * text[index] 是不是给 `$(…)`、`$((…))` 收尾的右括号（套在它们里面的括号也算）。
 * 这种右括号后面的词只是参数（`echo $(date) exit`），不是一条语句。只在这一行里配括号。
 */
function closesSubstitution(text, index) {
  if (text[index] !== ")") return false;
  const open = [];
  for (let at = 0; at < index; at += 1) {
    if (text[at] === "(") open.push(text[at - 1] === "$" || open.at(-1) === true);
    else if (text[at] === ")") open.pop();
  }
  return open.at(-1) === true;
}

/** text 里符合 pattern 的各条语句后面跟的那个词。 */
function statementWords(text, pattern) {
  return [...text.matchAll(pattern)]
    .filter((match) => !closesSubstitution(text, match.index))
    .map((match) => match[1]);
}

/** `dpkg-deb --ctrl-tarfile x.deb | tar -tf -` 的输出 → control、md5sums 之外的成员名。 */
export function debHookNames(listing) {
  return String(listing ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^\.\//, "").replace(/\/+$/, ""))
    .filter((name) => name !== "" && name !== "." && !DEB_CONTROL_BASE.includes(name));
}

/** 方括号让 rpm 在标签不存在时什么都不输出（不加会输出 (none)），数组型的触发器标签也能一并取出。 */
export function rpmHookQuery() {
  return RPM_HOOK_TAGS.map((tag) => `[%{${tag}}]`).join(RPM_INFO_SEP);
}

/** rpmHookQuery() 的输出 → { 标签名: 正文 }，只留包里真有内容的。 */
export function rpmHooks(text) {
  const parts = String(text ?? "").split(RPM_INFO_SEP);
  if (parts.length !== RPM_HOOK_TAGS.length) {
    throw new Error(
      `看不懂的 rpm 脚本查询结果：分出 ${parts.length} 段，应为 ${RPM_HOOK_TAGS.length} 段`,
    );
  }
  const pairs = RPM_HOOK_TAGS.map((tag, index) => [tag, parts[index]]);
  return Object.fromEntries(pairs.filter(([, body]) => body.trim() !== ""));
}

/**
 * found 是包里实际带的、registered 是登记的源文件内容，都是 { 名字: 正文 }。
 * 正文比较不计结尾的空白：rpmbuild 存脚本时会去掉结尾的换行（11-20 实测），源文件里通常带着，
 * 这一处差别不影响执行内容。
 */
export function hookFailures(found, registered) {
  const failures = [];
  const extra = Object.keys(found).filter((name) => !Object.hasOwn(registered, name));
  if (extra.length > 0) failures.push(`带了没登记的安装脚本：${extra.join(", ")}`);
  for (const [name, body] of Object.entries(registered)) {
    if (!Object.hasOwn(found, name)) {
      failures.push(`缺登记过的安装脚本：${name}`);
    } else if (found[name].trimEnd() !== body.trimEnd()) {
      failures.push(`安装脚本 ${name} 的内容和仓库里登记的源文件不一致`);
    }
  }
  return failures;
}

/**
 * 安装脚本只能以 0 退出。它失败时 deb 会停在装了一半的状态（版本号已经是新的），rpm 会报失败而包
 * 其实已经换成新的（11-23 在容器里实测）：两种情形更新安装小程序都没法给用户一个对的结论。
 * 这里只看写法，是静态的：不许开「出错即退」，每一处 exit 都得是 exit 0，最后一行得是 exit 0，
 * 不许中途 exec 别的程序（退出码会变成那个程序的，走不到最后的 exit 0）。
 * 查不到的：set -u 下用了没赋值的变量；被信号打断；trap 里写的 exit（引号里的 exit 这里不认，
 * `trap 'exit 1' TERM` 看不到）；经 `.`、eval 带进来的语句；前面带着赋值的 exit（`A=1 exit 1`）。
 * 反过来会多报的：双引号里的字样（`echo "1) exit now"`），碰到了换个说法。hooks 是 { 名字: 正文 }。
 */
export function hookExitFailures(hooks) {
  const failures = [];
  for (const [name, body] of Object.entries(hooks)) {
    const lines = String(body ?? "").split(/\r?\n/);
    const code = lines
      .map((text, index) => ({ text, number: index + 1 }))
      .filter(({ text }) => text.trim() !== "" && !COMMENT_LINE.test(text));
    if (ERREXIT_SHEBANG.test(lines[0]) || code.some(({ text }) => ERREXIT_SETTING.test(text))) {
      failures.push(`安装脚本 ${name} 开了出错即退（set -e）：里面哪条命令失败，整个安装就算失败`);
    }
    for (const { text, number } of code) {
      for (const status of statementWords(text, EXIT_STATEMENT)) {
        if (status !== SUCCESS_STATUS) {
          const shown = status === "" ? "exit（不带数字）" : `exit ${status}`;
          failures.push(`安装脚本 ${name} 第 ${number} 行是 ${shown}：安装脚本只能以 0 退出`);
        }
      }
      for (const program of statementWords(text, EXEC_STATEMENT)) {
        if (program !== "" && !REDIRECTION_WORD.test(program)) {
          failures.push(
            `安装脚本 ${name} 第 ${number} 行用 exec 换成了别的程序（exec ${program}）：退出码就成了那个程序的`,
          );
        }
      }
    }
    if (code.at(-1)?.text.trim() !== SUCCESS_EXIT) {
      failures.push(`安装脚本 ${name} 的最后一行不是 ${SUCCESS_EXIT}`);
    }
  }
  return failures;
}
