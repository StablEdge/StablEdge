/**
 * Which Node platform / arch pairs the launcher can serve, and the Windows 10 / 11 split.
 *
 * Only Windows x64 is enabled. Linux x64 is described here so it can be switched on later
 * (flip its status to SUPPORTED); until then it reports "not supported yet".
 */

export const STATUS_SUPPORTED = "supported";
export const STATUS_PENDING = "pending";
export const STATUS_UNSUPPORTED = "unsupported";

const NODE_WIN32 = "win32";
const NODE_LINUX = "linux";
const NODE_X64 = "x64";

/** Message keys for the two "not supported" flavours (see messages.mjs). */
export const REASON_PENDING = "linuxPending";
export const REASON_UNSUPPORTED = "unsupportedPlatform";

/** Name of the runtime inside the archive. */
export const RUNTIME_BASENAME = "stabledge-tui";
const WINDOWS_EXE_SUFFIX = ".exe";

/**
 * The terminal archive has one top-level directory; the runtime and its siblings (e.g. the
 * portable `wt\`) live inside it. Same naming as `flavorDistName` in
 * scripts/tui-dist-flavor.mjs; `{stem}` is the package's `archiveStem` (package-info.mjs).
 */
export const ARCHIVE_ROOT_TEMPLATE = "{stem}-{version}-{os}-{arch}";
const STEM_SLOT = "{stem}";
const VERSION_SLOT = "{version}";
const OS_SLOT = "{os}";
const ARCH_SLOT = "{arch}";

/**
 * First Windows build that is Windows 11. Must equal `WINDOWS_11_MIN_BUILD` in
 * src-tauri/src/tui_bridge/update_policy.rs (same algorithm as src/api/updateTarget.ts).
 */
export const WINDOWS_11_MIN_BUILD = 22000;
export const WINDOWS_10 = 10;
export const WINDOWS_11 = 11;
/** `os.release()` looks like `10.0.22631`; the build is segment 2 (0-based). */
const RELEASE_BUILD_INDEX = 2;
const RELEASE_SEPARATOR = ".";

const TARGETS = Object.freeze({
  [`${NODE_WIN32}-${NODE_X64}`]: Object.freeze({
    status: STATUS_SUPPORTED,
    nodePlatform: NODE_WIN32,
    nodeArch: NODE_X64,
    archiveOs: "windows",
    archiveArch: NODE_X64,
    archiveExtension: ".zip",
    exeName: `${RUNTIME_BASENAME}${WINDOWS_EXE_SUFFIX}`,
    verifiesSignatures: true,
  }),
  [`${NODE_LINUX}-${NODE_X64}`]: Object.freeze({
    status: STATUS_PENDING,
    nodePlatform: NODE_LINUX,
    nodeArch: NODE_X64,
    archiveOs: "linux",
    archiveArch: NODE_X64,
    /** To be confirmed with the Linux packaging when npm for Linux ships. */
    archiveExtension: ".tar.gz",
    exeName: RUNTIME_BASENAME,
    verifiesSignatures: false,
  }),
});

/**
 * @param {string} nodePlatform `process.platform`
 * @param {string} nodeArch `process.arch`
 * @returns {{ supported: true, target: object } | { supported: false, reasonKey: string }}
 */
export function resolveTarget(nodePlatform, nodeArch) {
  const target = TARGETS[`${nodePlatform}-${nodeArch}`];
  if (!target) return { supported: false, reasonKey: REASON_UNSUPPORTED };
  if (target.status === STATUS_PENDING) return { supported: false, reasonKey: REASON_PENDING };
  return { supported: true, target };
}

/** Directory name at the top of the archive for this target, version and archive stem. */
export function archiveRootName(target, version, stem) {
  return ARCHIVE_ROOT_TEMPLATE.replace(STEM_SLOT, stem)
    .replace(VERSION_SLOT, version)
    .replace(OS_SLOT, target.archiveOs)
    .replace(ARCH_SLOT, target.archiveArch);
}

/** Build number from `os.release()`; null when it cannot be read. */
export function windowsBuild(release) {
  const segment = String(release ?? "")
    .trim()
    .split(RELEASE_SEPARATOR)[RELEASE_BUILD_INDEX];
  const build = Number.parseInt(segment ?? "", 10);
  return Number.isInteger(build) && build > 0 ? build : null;
}

/**
 * 10 or 11. An unreadable build counts as 11, like update_policy.rs and updateTarget.ts.
 * @param {string} release `os.release()`
 */
export function windowsMajor(release) {
  const build = windowsBuild(release);
  return build !== null && build < WINDOWS_11_MIN_BUILD ? WINDOWS_10 : WINDOWS_11;
}
