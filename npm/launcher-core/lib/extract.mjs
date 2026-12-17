/**
 * Unpack the archive with the system's own bsdtar: %SystemRoot%\System32\tar.exe on Windows
 * (shipped since Windows 10 1803). bsdtar refuses absolute paths and `..` members unless -P
 * is given, so a hostile archive cannot write outside the target directory.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { LauncherError, EXIT_INSTALL, errorDetail } from "./errors.mjs";

export const TAR_EXE = "tar.exe";
const SYSTEM_DIR = "System32";
const SYSTEM_ROOT_ENV_KEYS = ["SystemRoot", "windir"];
const POSIX_TAR = "tar";
const WIN32 = "win32";
export const EXTRACT_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const STDERR_LIMIT = 200;

/** Path of the tar binary to use. */
export function tarPath(platform, env) {
  if (platform !== WIN32) return POSIX_TAR;
  const root = SYSTEM_ROOT_ENV_KEYS.map((key) => env[key]).find(Boolean);
  return root ? path.win32.join(root, SYSTEM_DIR, TAR_EXE) : TAR_EXE;
}

/** Arguments: extract `archive` into `dest`. */
export const tarArgs = (archive, dest) => ["-xf", archive, "-C", dest];

/**
 * Extract `archive` into `dest` (created if missing). Asynchronous on purpose: the install
 * lock's heartbeat keeps running while a large archive is unpacked.
 */
export async function extractArchive(archive, dest, { platform, env, run = execFile }) {
  fs.mkdirSync(dest, { recursive: true });
  const tool = tarPath(platform, env);
  await new Promise((resolve, reject) => {
    run(
      tool,
      tarArgs(archive, dest),
      {
        windowsHide: true,
        timeout: EXTRACT_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: "utf8",
      },
      (error, _stdout, stderr) => {
        if (!error) {
          resolve();
          return;
        }
        const detail =
          String(stderr || "")
            .trim()
            .slice(0, STDERR_LIMIT) || errorDetail(error);
        reject(new LauncherError("extractFailed", { detail, tool: TAR_EXE }, EXIT_INSTALL));
      },
    );
  });
}
