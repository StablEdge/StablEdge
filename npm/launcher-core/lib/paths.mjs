/**
 * Where the downloaded runtime is cached.
 *
 * Windows: %LOCALAPPDATA%\<cacheDir.win32>\npm-runtime\<version>\
 * Linux:   $XDG_CACHE_HOME/<cacheDir.linux>/npm-runtime/<version>/ (default ~/.cache)
 *
 * `cacheDir` comes from the package config (package-info.mjs), e.g. `StablEdge` / `stabledge`
 * for the team package and `StablEdge Me` / `stabledge-me` for StablEdge Me. Never under
 * %APPDATA%: that is where the desktop apps keep their data.
 */
import fs from "node:fs";
import path from "node:path";

import { LauncherError, EXIT_INSTALL } from "./errors.mjs";

export const WINDOWS_BASE_ENV = "LOCALAPPDATA";
export const LINUX_BASE_ENV = "XDG_CACHE_HOME";
export const LINUX_DEFAULT_CACHE_DIR = ".cache";
export const RUNTIME_DIR = "npm-runtime";

const WIN32 = "win32";
const LINUX = "linux";
export const LOCK_SUFFIX = ".lock";
export const PARTIAL_INFIX = ".partial-";
export const DOWNLOAD_INFIX = ".download-";
export const DOWNLOAD_EXTENSION = ".zip";

/** Release versions only: `x.y.z` with an optional `-prerelease` tag. */
export const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

/**
 * Cache root for this platform. Pure: everything comes from the arguments.
 * @param {{ platform: string, env: Record<string, string | undefined>, homedir: string,
 *           cacheDir: Record<string, string> }} input `cacheDir`: directory name per platform
 */
export function cacheRoot({ platform, env, homedir, cacheDir }) {
  if (platform === WIN32) {
    const base = env[WINDOWS_BASE_ENV];
    if (!base) {
      throw new LauncherError("cacheRootUnavailable", { variable: WINDOWS_BASE_ENV }, EXIT_INSTALL);
    }
    return path.win32.join(base, cacheDir[WIN32], RUNTIME_DIR);
  }
  // The XDG spec says relative values must be ignored.
  const xdg = env[LINUX_BASE_ENV];
  const base =
    xdg && path.posix.isAbsolute(xdg) ? xdg : path.posix.join(homedir, LINUX_DEFAULT_CACHE_DIR);
  return path.posix.join(base, cacheDir[LINUX], RUNTIME_DIR);
}

export const isVersionDirName = (name) => VERSION_PATTERN.test(name);

export const versionDir = (root, version) => path.join(root, version);
export const lockPath = (root, version) => path.join(root, `${version}${LOCK_SUFFIX}`);
export const partialDir = (root, version, token) =>
  path.join(root, `${version}${PARTIAL_INFIX}${token}`);
export const downloadPath = (root, version, token) =>
  path.join(root, `${version}${DOWNLOAD_INFIX}${token}${DOWNLOAD_EXTENSION}`);

/** Leftovers of an interrupted install of this version (partial dirs, temp downloads). */
export function isLeftoverOf(name, version) {
  return (
    name.startsWith(`${version}${PARTIAL_INFIX}`) || name.startsWith(`${version}${DOWNLOAD_INFIX}`)
  );
}

/**
 * Delete other versions' directories in our own cache root. Only directories whose name is a
 * version are touched; locks, leftovers of other versions and unknown entries stay.
 * @returns {string[]} names that were removed
 */
export function removeOtherVersions(root, keepVersion) {
  const removed = [];
  for (const entry of readEntries(root)) {
    if (!entry.isDirectory() || entry.name === keepVersion || !isVersionDirName(entry.name))
      continue;
    try {
      fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
      removed.push(entry.name);
    } catch {
      // Another version may still be running; it is cleaned up next time.
    }
  }
  return removed;
}

/** Delete leftovers of an interrupted install of `version` (call only while holding its lock). */
export function removeLeftovers(root, version) {
  for (const entry of readEntries(root)) {
    if (!isLeftoverOf(entry.name, version)) continue;
    try {
      fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
    } catch {
      // Best effort: a locked leftover does not block a fresh install.
    }
  }
}

function readEntries(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
}
