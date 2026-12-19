/**
 * check-package 的纯逻辑之五：出包路上从内置运行时里该去掉的文件（runtimes-constants.mjs 的
 * PACKAGED_OMIT_RULES：准备运行时的时候去掉的 OMIT_RULES，加上冻结之后去掉的 AFTER_FREEZE_OMIT_RULES），
 * 包里必须没有。包里要是还有，说明资源目录不是用这一版 prepare-runtimes、slim-runtimes 处理过的。
 * 不碰文件系统、不起进程。
 */
import { INSTALL_PREFIX } from "./package-constants.mjs";
import { PACKAGED_OMIT_RULES, RUNTIME } from "./runtimes-constants.mjs";

/** 各运行时装好后的目录；ripgrep 在仓库里放 linux/ripgrep，Linux 打包配置把它映射成 ripgrep。 */
export const RUNTIME_INSTALL_DIR = {
  [RUNTIME.PYTHON]: `${INSTALL_PREFIX}/python`,
  [RUNTIME.NODE]: `${INSTALL_PREFIX}/node`,
  [RUNTIME.RIPGREP]: `${INSTALL_PREFIX}/ripgrep`,
};

/** entries 是包里的条目（path 是装好后的绝对路径）；返回不合格项，每条清单规则至多一项。 */
export function omittedFailures(entries, rulesByRuntime = PACKAGED_OMIT_RULES) {
  const failures = [];
  for (const [name, rules] of Object.entries(rulesByRuntime)) {
    const prefix = `${RUNTIME_INSTALL_DIR[name]}/`;
    const inside = entries
      .filter((entry) => entry.path.startsWith(prefix))
      .map((entry) => ({ path: entry.path, relPath: entry.path.slice(prefix.length) }));
    for (const rule of rules) {
      const found = inside.filter((entry) => rule.match.test(entry.relPath));
      if (found.length === 0) continue;
      const paths = found.map((entry) => entry.path).join("、");
      failures.push(`该去掉的文件还在包里（${rule.what}）：${paths}`);
    }
  }
  return failures;
}
