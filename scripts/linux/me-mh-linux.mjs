/**
 * Linux 出 Me 包时，辅助程序带上本地模型组件（MH 的 wheel 和它的依赖）。Windows 那边是 build-me.mjs 的
 * prepareMhBundle，这里做同一件事，只有两处不同：
 * - 依赖按 manylinux 那份锁装（MANYLINUX_LOCK，和 Windows 的锁同一套版本，只是 wheel 换成 Linux 的）；
 * - 要整包收进辅助程序的包名照样取自 Windows 锁头里的 `# collect-all:`（manylinux 锁不写这一行，
 *   收哪些包和平台无关）。
 * 组件目录不进 git：出包前把 MH 的 dist/stabledge-mh-<提交>/ 整个拷到 src-tauri/resources/stabledge-mh/。
 */
import fs from "node:fs";
import path from "node:path";

import { MH_BUNDLE_REL, verifyMhBundle } from "../me-mh-bundle.mjs";

/** MH 给 Linux 出的依赖锁（CPython 3.12、manylinux x86_64、带哈希）。 */
export const MANYLINUX_LOCK = "requirements.lock.manylinux-x86_64.txt";
/** MH 的锁是对着这份辅助程序基础依赖的快照编的（Me 会话维护，Windows 出包也用它）。 */
export const ME_BASE_CONSTRAINTS = "scripts/me-sidecar-constraints.txt";
/** python/build_extras.py 认的环境变量。 */
export const MH_SIDECAR_ENV = {
  WHEELS: "STABLEDGE_SIDECAR_EXTRA_WHEELS",
  REQUIREMENTS: "STABLEDGE_SIDECAR_EXTRA_REQUIREMENTS",
  COLLECT: "STABLEDGE_SIDECAR_COLLECT",
  BASE_CONSTRAINTS: "STABLEDGE_SIDECAR_BASE_CONSTRAINTS",
};
const COLLECT_SEPARATOR = ",";

/**
 * 校验组件目录，给出冻结辅助程序那一步要多带的环境变量。不带组件的形态返回空的。
 * 返回 { problems, env, summary }：problems 不空就不该出包；summary 是打进出包日志的一句。
 * verify 只给测试换（组件目录本身怎么算对，由 me-mh-bundle.test.mjs 管）。
 */
export function resolveMhSidecarEnv(repoRoot, product, verify = verifyMhBundle) {
  if (!product.mhBundle) return { problems: [], env: {}, summary: null };
  const bundle = verify(repoRoot, { requireRelease: true, requireLock: true });
  if (!bundle.present) {
    const why = `${product.pkgName} 的辅助程序要带本地模型组件`;
    return {
      problems: [`缺 ${MH_BUNDLE_REL}（${why}）：把 MH 的 dist/stabledge-mh-<提交>/ 整个拷进去`],
      env: {},
      summary: null,
    };
  }
  const problems = bundle.failures.map((failure) => `本地模型组件：${failure}`);
  const lock = path.join(repoRoot, MH_BUNDLE_REL, MANYLINUX_LOCK);
  if (!fs.existsSync(lock))
    problems.push(`本地模型组件缺 ${MANYLINUX_LOCK}（Linux 按它装组件的依赖）`);
  const env = {
    [MH_SIDECAR_ENV.WHEELS]: bundle.wheelPath,
    [MH_SIDECAR_ENV.REQUIREMENTS]: lock,
    [MH_SIDECAR_ENV.COLLECT]: bundle.collect.join(COLLECT_SEPARATOR),
    [MH_SIDECAR_ENV.BASE_CONSTRAINTS]: path.join(repoRoot, ...ME_BASE_CONSTRAINTS.split("/")),
  };
  const manifest = bundle.manifest ?? {};
  const summary =
    `本地模型组件 ${manifest.mh_version}（${manifest.mh_commit}），依赖按 ${MANYLINUX_LOCK} 装，` +
    `整包收集：${bundle.collect.join(" ")}`;
  return { problems, env, summary };
}
