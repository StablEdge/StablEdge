/**
 * macOS 专属（保护清单 §50）：Xcode 新链接器坏掉 proc-macro dylib 的绕过。
 *
 * 现象：release 构建、`MACOSX_DEPLOYMENT_TARGET>=12`（Tauri 按 tauri.macos.conf.json 的
 * minimumSystemVersion 12.0 设置）时，ld-27037.1（Xcode 27.1）和 ld-27106.1（CLT 27.2）链出来的
 * proc-macro dylib chained fixups 损坏（`dyld_info -fixups` 报 `mis-aligned LINKEDIT string pool`），
 * rustc 加载失败报 `E0463 can't find crate for thiserror_impl`。ld-1266.8（CLT 26.4.1）正常，升级无效
 * （11-19 实测）。
 *
 * 做法：darwin 上给 RUSTFLAGS 追加 `-C link-arg=-Wl,-no_fixup_chains`，改用传统 dyld 信息；对最低 12 的
 * App 无功能影响。写进 `process.env`，后面 spawn 的 cargo / tauri / 合盖助手构建全部继承。
 * 调用方已带同一参数时不重复；调用方设了 CARGO_ENCODED_RUSTFLAGS（cargo 会忽略 RUSTFLAGS）时追加到它。
 * 非 darwin 原样返回，Windows / Linux 行为不变。
 */

export const NO_FIXUP_CHAINS_FLAG = "-C link-arg=-Wl,-no_fixup_chains";
const ENCODED_SEP = "\x1f";

/**
 * @param {NodeJS.ProcessEnv} env 就地修改
 * @param {string} [platform]
 * @returns {string | null} 实际改动的变量名；未改动返回 null
 */
export function applyMacosLinkerWorkaround(env, platform = process.platform) {
  if (platform !== "darwin") return null;
  const encoded = env.CARGO_ENCODED_RUSTFLAGS;
  if (encoded !== undefined && encoded !== "") {
    const parts = encoded.split(ENCODED_SEP);
    if (parts.includes("-Clink-arg=-Wl,-no_fixup_chains")) return null;
    if (
      parts.some((part, i) => part === "-C" && parts[i + 1] === "link-arg=-Wl,-no_fixup_chains")
    ) {
      return null;
    }
    env.CARGO_ENCODED_RUSTFLAGS = [...parts, "-C", "link-arg=-Wl,-no_fixup_chains"].join(
      ENCODED_SEP,
    );
    return "CARGO_ENCODED_RUSTFLAGS";
  }
  const current = (env.RUSTFLAGS ?? "").trim();
  if (current.includes("-no_fixup_chains")) return null;
  env.RUSTFLAGS = current ? `${current} ${NO_FIXUP_CHAINS_FLAG}` : NO_FIXUP_CHAINS_FLAG;
  return "RUSTFLAGS";
}

/** 交叉编译时本机产物用的链接器包装（同目录 shell 脚本，补 `-Wl,-no_fixup_chains` 后 exec cc）。 */
export const CROSS_HOST_LINKER_SCRIPT = "macos-cc-no-fixup-chains.sh";

/**
 * 保护清单 §53：带 `--target` 交叉编译时，cargo 不把 RUSTFLAGS 传给本机产物（proc-macro、build script），
 * 上面的绕过对它们无效，proc-macro dylib 照样坏（11-24 实测 E0463 thiserror_impl）。但本机产物仍按
 * `target.<本机 triple>.linker` 链接，于是设 `CARGO_TARGET_<HOST>_LINKER` 指向包装脚本。
 * 非 darwin、非交叉、或调用方已设该变量时不动。
 * @param {NodeJS.ProcessEnv} env 就地修改
 * @param {{ cross: boolean; hostArch: string | null } | null} target macos-target.mjs 的解析结果
 * @param {string} scriptsDir 包装脚本所在目录
 * @param {string} [platform]
 * @returns {string | null} 实际设置的变量名；未改动返回 null
 */
export function applyMacosCrossHostLinker(env, target, scriptsDir, platform = process.platform) {
  if (platform !== "darwin" || !target?.cross || !target.hostArch) return null;
  const name = `CARGO_TARGET_${target.hostArch.toUpperCase()}_APPLE_DARWIN_LINKER`;
  if (env[name]) return null;
  env[name] = `${scriptsDir.replace(/\/+$/, "")}/${CROSS_HOST_LINKER_SCRIPT}`;
  return name;
}
