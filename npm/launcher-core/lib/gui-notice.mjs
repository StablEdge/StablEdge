/**
 * One-time notice for packages whose desktop app puts a command of the same name on PATH
 * (`stabledgeLauncher.guiSameCommand`). StablEdge Me: the desktop installer adds
 * `<install dir>\bin\seme.exe`, npm adds its own `seme` shim; whichever comes first on PATH runs.
 * Both follow one command contract (Me terminal alignment §7.1), so this only says how to tell
 * them apart. Shown once per cache root, and only once the desktop command is actually found.
 *
 * Windows only: on Linux the Me terminal and desktop packages conflict and are never installed
 * together.
 */
import fs from "node:fs";
import path from "node:path";

/** Marker in the cache root: present = the notice was shown. */
export const NOTICE_MARKER_FILE = "gui-command-notice-shown";
export const NOTICE_KEY = "guiSameCommand";
const WIN32 = "win32";
/** npm's own shims are `.cmd`, `.ps1` and extensionless; the desktop app's command is an `.exe`. */
const EXE_SUFFIX = ".exe";
/** Windows keeps the variable as `Path`; look it up case-insensitively. */
const PATH_VARIABLE = "path";
const QUOTED = /^"(.*)"$/;

/** Directories on PATH (Windows rules: `;`-separated, quotes stripped, empty entries dropped). */
export function pathEntries(env) {
  const key = Object.keys(env).find((name) => name.toLowerCase() === PATH_VARIABLE);
  const value = key ? (env[key] ?? "") : "";
  return value
    .split(path.win32.delimiter)
    .map((dir) => dir.trim().replace(QUOTED, "$1"))
    .filter(Boolean);
}

/** First `<command>.exe` on PATH, or null. */
export function findGuiCommand({ env, command, exists = fs.existsSync }) {
  for (const dir of pathEntries(env)) {
    const candidate = path.win32.join(dir, `${command}${EXE_SUFFIX}`);
    if (exists(candidate)) return candidate;
  }
  return null;
}

/**
 * Show the notice if this package opted in, we are on Windows, it was not shown before and the
 * desktop command is on PATH. Never throws: a failed marker write only means it shows again.
 * @param {{ config: { command: string, guiSameCommand: boolean }, platform: string,
 *           env: Record<string, string | undefined>, root: string,
 *           say: (key: string, params: object) => void,
 *           exists?: (file: string) => boolean, writeMarker?: (file: string) => void }} input
 * @returns {string | null} path of the desktop command when the notice was shown
 */
export function noticeGuiCommandOnce({
  config,
  platform,
  env,
  root,
  say,
  exists = fs.existsSync,
  writeMarker = writeMarkerFile,
}) {
  if (!config.guiSameCommand || platform !== WIN32) return null;
  const marker = path.win32.join(root, NOTICE_MARKER_FILE);
  if (exists(marker)) return null;
  const found = findGuiCommand({ env, command: config.command, exists });
  if (!found) return null;
  say(NOTICE_KEY, { path: found });
  writeMarker(marker);
  return found;
}

function writeMarkerFile(marker) {
  try {
    fs.writeFileSync(marker, "");
  } catch {
    // Best effort: the notice simply shows again next time.
  }
}
