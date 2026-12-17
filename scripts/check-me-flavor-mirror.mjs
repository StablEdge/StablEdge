/**
 * check-me-flavor 的镜像核对（me 分支专有）：形态值在 Rust 宿主之外还有两份镜像，
 * 必须与 `src-tauri/src/flavor.rs` 同步——
 *   1. 前端能力位 `src/platform/buildFlavor.ts` 的 `BUILD_CAPS` 与 Rust `caps` 同名同值；
 *   2. 终端客户端 `tui/src/flavor.rs` 连上宿主前要用的名字（数据目录、identifier、宿主程序名）；
 *   3. 前端 `src/platform/meStrippedCommands.ts` 的命令名单与命令登记表里 Me 不注册的条目一致。
 * 纯函数，只收源码文本、返回失败说明，便于单测。
 */

/** 能力位取值归一：两边的形态常量都写成 ME。 */
function normalizeCap(expr) {
  return expr
    .replace(/\s+/g, "")
    .replace(/IS_ME_BUILD/g, "ME")
    .replace(/IS_ME/g, "ME");
}

function sliceBlock(source, marker, end) {
  const start = source.indexOf(marker);
  if (start < 0) return null;
  const stop = source.indexOf(end, start + marker.length);
  return source.slice(start, stop < 0 ? undefined : stop);
}

export function parseRustCaps(rustFlavor) {
  const block = sliceBlock(rustFlavor, "pub mod caps", "\n}");
  if (!block) return null;
  return Object.fromEntries(
    [...block.matchAll(/pub const (\w+): bool = ([^;]+);/g)].map((m) => [m[1], normalizeCap(m[2])]),
  );
}

export function parseTsCaps(buildFlavorTs) {
  const block = sliceBlock(buildFlavorTs, "BUILD_CAPS = Object.freeze({", "});");
  if (!block) return null;
  return Object.fromEntries(
    [...block.matchAll(/^\s*(\w+): ([^,\n]+),/gm)].map((m) => [m[1], normalizeCap(m[2])]),
  );
}

export function capsMirrorFailures(rustFlavor, buildFlavorTs) {
  const rust = parseRustCaps(rustFlavor);
  const ts = parseTsCaps(buildFlavorTs);
  if (!rust) return ["flavor.rs 找不到 pub mod caps"];
  if (!ts) return ["buildFlavor.ts 找不到 BUILD_CAPS = Object.freeze({…})"];
  const failures = [];
  for (const key of new Set([...Object.keys(rust), ...Object.keys(ts)])) {
    if (!(key in ts)) failures.push(`buildFlavor.ts BUILD_CAPS 缺少能力位 ${key}`);
    else if (!(key in rust)) failures.push(`buildFlavor.ts 多出 Rust caps 没有的能力位 ${key}`);
    else if (rust[key] !== ts[key])
      failures.push(`能力位 ${key} 两端取值不一致（Rust ${rust[key]} / 前端 ${ts[key]}）`);
  }
  return failures;
}

function tuiValues(tuiFlavor, cfg) {
  const block = sliceBlock(tuiFlavor, `${cfg}\nmod values`, "\n}") ?? "";
  return Object.fromEntries(
    [...block.matchAll(/pub const (\w+): &str = "([^"]*)";/g)].map((m) => [m[1], m[2]]),
  );
}

const ME_STRIPPED_ATTR = '#[cfg(not(feature = "me"))]';

/** 命令登记表里前一行是 `#[cfg(not(feature = "me"))]` 的条目，取路径最后一段作命令名。 */
export function parseRustStrippedCommands(registrySources) {
  const names = new Set();
  for (const source of registrySources) {
    const lines = source.split(/\r?\n/).map((line) => line.trim());
    lines.forEach((line, i) => {
      if (line !== ME_STRIPPED_ATTR) return;
      const entry = /^(?:\w+::)+(\w+),?$/.exec(lines[i + 1] ?? "");
      if (entry) names.add(entry[1]);
    });
  }
  return names;
}

export function parseTsStrippedCommands(strippedTs) {
  const block = sliceBlock(strippedTs, "ME_STRIPPED_COMMANDS", "]);");
  if (!block) return null;
  return new Set([...block.matchAll(/^\s*"(\w+)",/gm)].map((m) => m[1]));
}

/** @param registrySources `src-tauri/src/command_registry/*.rs` 的源码文本。 */
export function strippedCommandsMirrorFailures(registrySources, strippedTs) {
  const rust = parseRustStrippedCommands(registrySources);
  const ts = parseTsStrippedCommands(strippedTs);
  if (!ts) return ["meStrippedCommands.ts 找不到 ME_STRIPPED_COMMANDS 名单"];
  const failures = [];
  for (const name of rust)
    if (!ts.has(name)) failures.push(`meStrippedCommands.ts 缺少 Me 不注册的命令 ${name}`);
  for (const name of ts)
    if (!rust.has(name))
      failures.push(`meStrippedCommands.ts 里的 ${name} 在命令登记表里没有标 Me 不注册`);
  return failures;
}

/**
 * @param expected `{team, me}`，每档 `{DATA_DIR_NAME, APP_IDENTIFIER, HOST_EXE_STEM}`，
 *   由调用方从 flavor.rs / storage-locator / Tauri 配置取。
 */
export function tuiMirrorFailures(tuiFlavor, expected) {
  const actual = {
    team: tuiValues(tuiFlavor, '#[cfg(not(feature = "me"))]'),
    me: tuiValues(tuiFlavor, '#[cfg(feature = "me")]'),
  };
  const failures = [];
  for (const side of ["team", "me"])
    for (const [key, want] of Object.entries(expected[side]))
      if (actual[side][key] !== want)
        failures.push(
          `tui/src/flavor.rs（${side}）${key} 应为 ${want}（现为 ${actual[side][key]}）`,
        );
  return failures;
}
