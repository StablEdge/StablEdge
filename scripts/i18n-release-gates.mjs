/**
 * 发版前的 i18n 门禁（用户 11-12 定）：打包前依次跑下列 npm 脚本，任何一项不通过就中止打包。
 * release.mjs 在 step 2 之后调用 runReleaseI18nGates，dry-run 同样执行。
 * 本模块只编排与生成报错文案，执行命令的函数由调用方注入，便于单测。
 */

/** 门禁顺序即执行顺序；check:i18n-keys 链末尾也会跑 check:i18n-complete，这里单列是为了报错时点名。 */
export const RELEASE_I18N_GATES = Object.freeze([
  Object.freeze({
    script: "check:i18n-keys",
    covers: "key 集合、括号、占位符、禁用词、汉字残留（链末尾含 check:i18n-complete）",
  }),
  Object.freeze({
    script: "check:i18n-complete",
    covers: "手写完整性：缺 key、空值、未翻译、中文标点 / 假名残留、白名单失效",
  }),
]);

const NPM_RUN = "npm run";
const SUMMARY_FLAG = "--summary";
const DOC = "docs/i18n-手写语言包约定.md「完整性门禁」";

/** 中止打包时的报错：写明哪个门禁、退出码、怎么复现。 */
export function gateFailureMessage(gate, status) {
  return [
    `i18n 门禁 ${gate.script} 未通过（退出码 ${status}），已中止打包。`,
    `覆盖范围：${gate.covers}。`,
    `复现：在 stabledge_desktop 下运行 \`${NPM_RUN} ${gate.script}\``,
    `（按规则、语种计数可用 \`node scripts/check-i18n-complete.mjs ${SUMMARY_FLAG}\`）；规则见 ${DOC}。`,
  ].join("");
}

/**
 * 依次运行门禁，遇到第一个失败就停。
 * @param {(script: string) => number | null} runScript 运行 `npm run <script>`，返回退出码
 * @returns {{ gate: { script: string, covers: string }, status: number | null, message: string } | null}
 */
export function runReleaseI18nGates(runScript) {
  for (const gate of RELEASE_I18N_GATES) {
    const status = runScript(gate.script);
    if (status !== 0) return { gate, status, message: gateFailureMessage(gate, status) };
  }
  return null;
}
