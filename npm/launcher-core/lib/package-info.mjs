/**
 * Files shipped inside the npm package next to the code:
 *
 * - `package.json`: its `version` is the app version (scripts/npm-pack.mjs writes it), and its
 *   `stabledgeLauncher` field says which product this package is (see parseLauncherConfig).
 * - `lib/package.generated.json`: our own executables and the expected signer subject.
 * - Files a download source needs (e.g. the DAB source's server table) live in that source's
 *   directory under `lib/sources/`.
 *
 * Generated files are written at pack time and are not committed. The launcher core holds no
 * product name, command name or download address of its own: all of them come from here.
 */
import fs from "node:fs";

import { LauncherError, EXIT_INSTALL } from "./errors.mjs";

export const PACKAGE_FILE = "package.generated.json";
export const MANIFEST_FILE = "package.json";
/** Field of package.json that describes the product (see parseLauncherConfig). */
export const LAUNCHER_FIELD = "stabledgeLauncher";

/** Keys inside package.generated.json. */
export const OWN_EXECUTABLES_FIELD = "ownExecutables";
export const SIGNER_SUBJECT_FIELD = "signerSubject";

/** Placeholder version in the committed package.json (unreleased development copy). */
export const PLACEHOLDER_VERSION = "0.0.0";

/** Platforms that have a cache directory name in `cacheDir`. */
export const CACHE_PLATFORMS = Object.freeze(["win32", "linux"]);
/** npm command names: lowercase, digits, dashes. */
const COMMAND_PATTERN = /^[a-z][a-z0-9-]*$/;
/** Source kinds map to `lib/sources/<kind>/index.mjs`. */
const SOURCE_KIND_PATTERN = /^[a-z]+$/;
/** A single directory name: no separators, no `.` / `..`, nothing Windows refuses. */
const DIR_NAME_PATTERN = /^(?!\.{1,2}$)[^\\/:*?"<>|]+$/;

const LIB_DIR_URL = new URL("./", import.meta.url);
const PACKAGE_ROOT_URL = new URL("../", import.meta.url);

function readJson(url, displayName) {
  try {
    return JSON.parse(fs.readFileSync(url, "utf8"));
  } catch {
    throw new LauncherError("packageIncomplete", { file: displayName }, EXIT_INSTALL);
  }
}

const incomplete = (field) =>
  new LauncherError("packageIncomplete", { file: `${MANIFEST_FILE}#${field}` }, EXIT_INSTALL);

const nonEmptyString = (value) => typeof value === "string" && value.trim() !== "";

/** The package's own package.json (parsed). */
export function readManifest() {
  return readJson(new URL(MANIFEST_FILE, PACKAGE_ROOT_URL), MANIFEST_FILE);
}

/** Version of this npm package (= app version of the runtime to download). */
export function ownVersion(manifest = readManifest()) {
  return typeof manifest.version === "string" ? manifest.version : "";
}

/**
 * Validate the product description of a package.json (pure):
 *
 *   "stabledgeLauncher": {
 *     "command": "seme",                     // name in help and messages
 *     "product": "StablEdge Me",             // name in messages
 *     "archiveStem": "stabledge-me-tui",     // archive `<stem>-<version>-<os>-<arch>`
 *     "cacheDir": { "win32": "StablEdge Me", "linux": "stabledge-me" },
 *     "source": { "kind": "github", ... },   // lib/sources/<kind>/, other keys are its options
 *     "guiSameCommand": true                 // optional: the desktop app puts a command of the
 *                                            // same name on PATH (see gui-notice.mjs)
 *   }
 *
 * @returns {{ packageName: string, command: string, product: string, archiveStem: string,
 *             cacheDir: Record<string, string>, source: { kind: string },
 *             guiSameCommand: boolean }}
 */
export function parseLauncherConfig(manifest) {
  const packageName = manifest?.name;
  if (!nonEmptyString(packageName)) throw incomplete("name");
  const config = manifest?.[LAUNCHER_FIELD];
  if (!config || typeof config !== "object") throw incomplete(LAUNCHER_FIELD);
  const { command, product, archiveStem, cacheDir, source, guiSameCommand = false } = config;
  if (typeof command !== "string" || !COMMAND_PATTERN.test(command)) {
    throw incomplete(`${LAUNCHER_FIELD}.command`);
  }
  if (!nonEmptyString(product)) throw incomplete(`${LAUNCHER_FIELD}.product`);
  if (typeof archiveStem !== "string" || !COMMAND_PATTERN.test(archiveStem)) {
    throw incomplete(`${LAUNCHER_FIELD}.archiveStem`);
  }
  const dirs = {};
  for (const platform of CACHE_PLATFORMS) {
    const name = cacheDir?.[platform];
    if (typeof name !== "string" || !DIR_NAME_PATTERN.test(name) || name.trim() !== name) {
      throw incomplete(`${LAUNCHER_FIELD}.cacheDir.${platform}`);
    }
    dirs[platform] = name;
  }
  if (!source || typeof source !== "object" || !SOURCE_KIND_PATTERN.test(source.kind ?? "")) {
    throw incomplete(`${LAUNCHER_FIELD}.source.kind`);
  }
  if (typeof guiSameCommand !== "boolean") throw incomplete(`${LAUNCHER_FIELD}.guiSameCommand`);
  return {
    packageName,
    command,
    product: product.trim(),
    archiveStem,
    cacheDir: Object.freeze(dirs),
    source: Object.freeze({ ...source }),
    guiSameCommand,
  };
}

/** Placeholders every message may use: `{command}`, `{package}`, `{product}`. */
export function brandParams(config) {
  return { command: config.command, package: config.packageName, product: config.product };
}

/**
 * Load the download source named in the config: `lib/sources/<kind>/index.mjs`. A package
 * built for another source does not ship this directory, which reads as "incomplete".
 */
export async function loadSource(config, importer = (url) => import(url)) {
  const file = `sources/${config.source.kind}/index.mjs`;
  try {
    return await importer(new URL(file, LIB_DIR_URL).href);
  } catch {
    throw new LauncherError("packageIncomplete", { file: `lib/${file}` }, EXIT_INSTALL);
  }
}

/** `{ ownExecutables, signerSubject }`; an empty subject means "unsigned dev package". */
export function loadPackageConfig() {
  const data = readJson(new URL(PACKAGE_FILE, LIB_DIR_URL), PACKAGE_FILE);
  return parsePackageConfig(data);
}

/** Validate the shape of package.generated.json (pure). */
export function parsePackageConfig(data) {
  const executables = data?.[OWN_EXECUTABLES_FIELD];
  const subject = data?.[SIGNER_SUBJECT_FIELD];
  const valid =
    Array.isArray(executables) &&
    executables.length > 0 &&
    executables.every((rel) => typeof rel === "string" && rel.length > 0) &&
    typeof subject === "string";
  if (!valid) throw new LauncherError("packageIncomplete", { file: PACKAGE_FILE }, EXIT_INSTALL);
  return { ownExecutables: [...executables], signerSubject: subject };
}
