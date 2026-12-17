/**
 * 构建渠道（dev / internal / release / me）的单一真源。me 是 me 分支专有的个人版 StablEdge Me，
 * 由 `scripts/build-me.mjs` 设置；它不走 release.mjs，也不带团队版服务器表，「正式服务器」类断言同样跳过。
 *
 * 为什么需要渠道：仓库里提交的 `src/api/auth/serverRegistry.ts` 的 `_B` 是 dev
 * 服务器表（内网测试服务器），正式包在打包前由 `scripts/encrypt-servers.mjs`
 * 把它改写成正式表（docs/打包说明-windows11.md §2）；内部版则故意沿用 dev 表。
 * 因此「服务器表只能含正式服务器」「服务器表的 host 必须被正式 CSP / capability
 * 放通」这两条断言只对 release 渠道成立；dev 工作树和内部版跑它们必然失败。
 *
 * 渠道靠环境变量 `STABLEDGE_BUILD_CHANNEL` 区分：
 *   - 未设置：按 dev 处理（日常 `check:all` / `check:structure` / 直跑 `tauri dev`）；
 *   - 值不认识（拼错等）：一律报错，绝不回落成 dev，避免把 `relase` 当成 dev 静默跳过强校验；
 *   - `scripts/release.mjs` 非 `--dry-run` 时必须显式设置为 release 或 internal（fail-closed），
 *     防止正式打包忘记设置而让强校验被跳过。
 */

/** 环境变量名：构建渠道。 */
export const BUILD_CHANNEL_ENV = "STABLEDGE_BUILD_CHANNEL";

/** 构建渠道取值。 */
export const BUILD_CHANNEL = Object.freeze({
  DEV: "dev",
  INTERNAL: "internal",
  RELEASE: "release",
  ME: "me",
});

/** 未设置环境变量时的默认渠道（仅日常检查使用；release.mjs 正式打包不接受默认值）。 */
export const DEFAULT_BUILD_CHANNEL = BUILD_CHANNEL.DEV;

/** release.mjs 非 dry-run 时允许的渠道。 */
export const PACKAGING_BUILD_CHANNELS = Object.freeze([
  BUILD_CHANNEL.RELEASE,
  BUILD_CHANNEL.INTERNAL,
]);

const KNOWN_CHANNELS = Object.freeze(Object.values(BUILD_CHANNEL));

/** 非 release 渠道跳过「正式服务器」类断言时必须打印的提示（不允许静默跳过）。 */
export function releaseHandoffNotice(checkName, channel) {
  return (
    `[${checkName}] 当前构建渠道 ${BUILD_CHANNEL_ENV}=${channel}：本项已移交 release 阶段校验` +
    `（${BUILD_CHANNEL_ENV}=${BUILD_CHANNEL.RELEASE} 时执行），本次跳过。`
  );
}

export class BuildChannelError extends Error {
  constructor(message) {
    super(message);
    this.name = "BuildChannelError";
  }
}

/**
 * 解析当前构建渠道。未设置（或空串）→ DEFAULT_BUILD_CHANNEL；值不认识 → 抛 BuildChannelError。
 * @param {Record<string, string | undefined>} env
 * @returns {"dev" | "internal" | "release" | "me"}
 */
export function resolveBuildChannel(env) {
  const raw = env[BUILD_CHANNEL_ENV];
  if (raw === undefined || raw.trim() === "") return DEFAULT_BUILD_CHANNEL;
  const value = raw.trim();
  if (!KNOWN_CHANNELS.includes(value)) {
    throw new BuildChannelError(
      `${BUILD_CHANNEL_ENV}=${JSON.stringify(raw)} 不是合法的构建渠道；只允许 ${KNOWN_CHANNELS.join(" / ")}。`,
    );
  }
  return value;
}

/**
 * release.mjs 使用的渠道解析：dry-run 沿用 resolveBuildChannel；正式打包必须显式设置
 * release 或 internal，未设置或设成 dev 都抛 BuildChannelError（fail-closed）。
 * @param {Record<string, string | undefined>} env
 * @param {{ dryRun: boolean }} opts
 */
export function resolvePackagingChannel(env, { dryRun }) {
  const channel = resolveBuildChannel(env);
  if (dryRun) return channel;
  const raw = env[BUILD_CHANNEL_ENV];
  if (raw === undefined || raw.trim() === "" || !PACKAGING_BUILD_CHANNELS.includes(channel)) {
    throw new BuildChannelError(
      `正式打包必须显式设置 ${BUILD_CHANNEL_ENV}=${PACKAGING_BUILD_CHANNELS.join(" 或 ")}` +
        `（正式版用 ${BUILD_CHANNEL.RELEASE}，内部版用 ${BUILD_CHANNEL.INTERNAL}）；当前为 ${JSON.stringify(raw ?? null)}。`,
    );
  }
  return channel;
}
