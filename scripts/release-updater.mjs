/**
 * 「这次出包带不带应用内更新、要不要在构建机上出更新签名」的唯一算法。
 * 只看传进来的平台和环境变量，不读 process.env、不退出进程：配置不对就抛 UpdaterConfigError，
 * 由调用方（scripts/release.mjs 管 Windows 和 macOS，scripts/linux/build-packages.mjs 管 Linux）决定怎么报。
 *
 * 两个平台族的规则不一样：
 *   - Windows、macOS：更新包就是安装包本身，打包时当场用私钥签。私钥、公钥、地址三样要么都给、
 *     要么都不给；「带更新」和「出更新签名」永远同真同假。
 *   - Linux：更新私钥不上 Linux 构建机（用户定：更新签名在 Windows 发版机上、GPG 签名之后做）。
 *     所以只要公钥和地址两样；环境里出现私钥或它的口令就报错，不是忽略；「出更新签名」恒为假。
 *     地址里必须带区分 deb、rpm 的变量：两种包共用一个地址模板，不带就会拿到别的包类型的更新。
 *
 * 地址变量里可以按顺序写几条，用空白隔开：更新插件依次试，前一条拿不到才用后一条（备用地址）。
 * 每一条各自过 HTTPS、变量的检查；只写一条时和以前完全一样。
 */

export const UPDATER_ENV = Object.freeze({
  /** "1" 必须带更新，"0" 强制不带，未设置则看其余变量给没给。 */
  REQUIRED: "STABLEDGE_UPDATER_REQUIRED",
  PRIVATE_KEY: "TAURI_SIGNING_PRIVATE_KEY",
  PRIVATE_KEY_PASSWORD: "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
  PUBKEY: "STABLEDGE_UPDATER_PUBKEY",
  ENDPOINT: "STABLEDGE_UPDATER_ENDPOINT",
  /** "1" 时允许非 HTTPS 的地址，只给本地联调用。 */
  ALLOW_INSECURE: "STABLEDGE_UPDATER_ALLOW_INSECURE",
});

export const LINUX_PLATFORM = "linux";
/**
 * Linux 的更新地址里必须出现的变量（更新插件在请求前替换）。以后地址里要多带别的信息，在这里加。
 */
export const LINUX_ENDPOINT_VARIABLES = Object.freeze(["{{bundle_type}}"]);

const FLAG_ON = "1";
const FLAG_OFF = "0";
const SECURE_SCHEME = "https://";
/** URL 里不会出现空白，用它隔开几条地址不会拆坏任何一条。 */
const ENDPOINT_SEPARATOR = /\s+/;

/** 地址变量的原文拆成按顺序的地址清单；没给就是空清单。 */
export function splitUpdaterEndpoints(raw) {
  return (raw ?? "").split(ENDPOINT_SEPARATOR).filter(Boolean);
}

export class UpdaterConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "UpdaterConfigError";
  }
}

function requiredFlag(env) {
  const required = env[UPDATER_ENV.REQUIRED];
  if (required !== undefined && required !== FLAG_OFF && required !== FLAG_ON) {
    throw new UpdaterConfigError(`${UPDATER_ENV.REQUIRED} 只允许 0 / 1 / 未设置。`);
  }
  return required;
}

function requireSecureEndpoints(endpoints, env) {
  if (env[UPDATER_ENV.ALLOW_INSECURE] === FLAG_ON) return;
  const insecure = endpoints.filter((endpoint) => !endpoint.startsWith(SECURE_SCHEME));
  if (insecure.length === 0) return;
  throw new UpdaterConfigError(
    `updater endpoint 必须使用 HTTPS（${insecure.join("、")}）；本地联调需显式设置 ${UPDATER_ENV.ALLOW_INSECURE}=1。`,
  );
}

function desktopConfig(env, required, values) {
  const core = [values.privateKey, values.pubkey, values.endpoint];
  const allCore = core.every(Boolean);
  if (core.some(Boolean) && !allCore) {
    throw new UpdaterConfigError(
      `updater ENV 处于半配置状态；${UPDATER_ENV.PRIVATE_KEY}、` +
        `${UPDATER_ENV.PUBKEY}、${UPDATER_ENV.ENDPOINT} 必须同时提供。`,
    );
  }
  if (required === FLAG_ON && !allCore) {
    throw new UpdaterConfigError(
      `${UPDATER_ENV.REQUIRED}=1，但 updater 公钥、endpoint 或私钥未配置。` +
        `${UPDATER_ENV.PRIVATE_KEY_PASSWORD} 仅在私钥本身已加密时需要。`,
    );
  }
  if (allCore) requireSecureEndpoints(values.endpoints, env);
  const enabled = required === FLAG_OFF ? false : allCore;
  return { enabled, signArtifacts: enabled };
}

function linuxConfig(env, required, values, endpointVariables) {
  const secrets = [UPDATER_ENV.PRIVATE_KEY, UPDATER_ENV.PRIVATE_KEY_PASSWORD].filter(
    (name) => env[name],
  );
  if (secrets.length > 0) {
    throw new UpdaterConfigError(
      `环境里设了 ${secrets.join("、")}：更新私钥不上 Linux 构建机，Linux 包的更新签名在出包之后另做。` +
        "把它从这次构建的环境里去掉再出包。",
    );
  }
  const core = [values.pubkey, values.endpoint];
  const allCore = core.every(Boolean);
  if (core.some(Boolean) && !allCore) {
    throw new UpdaterConfigError(
      `updater ENV 处于半配置状态；${UPDATER_ENV.PUBKEY}、${UPDATER_ENV.ENDPOINT} 必须同时提供。`,
    );
  }
  if (required === FLAG_ON && !allCore) {
    throw new UpdaterConfigError(`${UPDATER_ENV.REQUIRED}=1，但 updater 公钥或 endpoint 未配置。`);
  }
  if (allCore) {
    requireSecureEndpoints(values.endpoints, env);
    for (const endpoint of values.endpoints) {
      const missing = endpointVariables.filter((name) => !endpoint.includes(name));
      if (missing.length > 0) {
        throw new UpdaterConfigError(
          `Linux 的 updater endpoint（${endpoint}）里必须带 ${missing.join("、")}：deb 和 rpm 共用一个地址模板。`,
        );
      }
    }
  }
  return { enabled: required === FLAG_OFF ? false : allCore, signArtifacts: false };
}

/**
 * 算出这次出包的更新配置。
 * @param {string} platform process.platform 的取值
 * @param {Record<string, string | undefined>} env
 * @returns {{ enabled: boolean, signArtifacts: boolean, required: boolean, allowInsecure: boolean,
 *   privateKey?: string, password?: string, pubkey?: string, endpoint?: string, endpoints: string[] }}
 *   enabled：应用带不带应用内更新；signArtifacts：打包工具要不要当场出更新签名。
 *   endpoint 是变量原文，endpoints 是拆开后按顺序的地址。
 */
export function resolveUpdaterConfig(
  platform,
  env,
  // Linux 地址里必须出现的变量。StablEdge Me 三个平台共用一份 latest.json、按键名分 deb 和 rpm，
  // 不带变量（linux-product-table.mjs 的 updaterEndpointVariables）。
  { linuxEndpointVariables = LINUX_ENDPOINT_VARIABLES } = {},
) {
  const required = requiredFlag(env);
  const values = {
    privateKey: env[UPDATER_ENV.PRIVATE_KEY],
    password: env[UPDATER_ENV.PRIVATE_KEY_PASSWORD],
    pubkey: env[UPDATER_ENV.PUBKEY],
    endpoint: env[UPDATER_ENV.ENDPOINT],
    endpoints: splitUpdaterEndpoints(env[UPDATER_ENV.ENDPOINT]),
  };
  const mode =
    platform === LINUX_PLATFORM
      ? linuxConfig(env, required, values, linuxEndpointVariables)
      : desktopConfig(env, required, values);
  return {
    ...mode,
    required: required === FLAG_ON,
    allowInsecure: env[UPDATER_ENV.ALLOW_INSECURE] === FLAG_ON,
    ...values,
  };
}

/**
 * 带更新时要并进 tauri 配置的那一段（公钥、地址；要当场签名时再打开 createUpdaterArtifacts）。
 * 不带更新时返回 null。里面只有公开值。
 */
export function updaterConfigOverride(updater) {
  if (!updater.enabled) return null;
  return {
    ...(updater.signArtifacts ? { bundle: { createUpdaterArtifacts: true } } : {}),
    plugins: {
      updater: {
        pubkey: updater.pubkey,
        endpoints: updater.endpoints ?? splitUpdaterEndpoints(updater.endpoint),
        ...(updater.allowInsecure ? { dangerousInsecureTransportProtocol: true } : {}),
      },
    },
  };
}
