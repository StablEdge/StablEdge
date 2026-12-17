/**
 * First-run install of one runtime version into the cache:
 *
 *   lock -> the download source finds the archive and calls back to download it with
 *   size/sha256 checks -> extract into `<version>.partial-<random>` -> Authenticode of our
 *   own executables (inside the archive's top-level directory) -> atomic rename to
 *   `<version>` -> delete other versions -> unlock.
 *
 * Any failure deletes the temporary file and the partial directory; nothing is run.
 *
 * A download source is `lib/sources/<kind>/index.mjs` (package-info.mjs::loadSource) and
 * exports:
 *   - `MESSAGES`: its own sentences by language (merged into the translator);
 *   - `obtainArchive(ctx, download)`: find this version's archive and call
 *     `download({ url, sha256, sizeBytes })` (sizeBytes may be null), retrying with a fresh
 *     URL if the source allows; resolves with the artifact that was downloaded.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { downloadVerified } from "./download.mjs";
import { LauncherError, EXIT_INSTALL, errorDetail } from "./errors.mjs";
import { extractArchive } from "./extract.mjs";
import { acquireLock } from "./lock.mjs";
import { loadPackageConfig } from "./package-info.mjs";
import * as paths from "./paths.mjs";
import { archiveRootName } from "./platform.mjs";
import { verifyExecutables } from "./verify.mjs";

const TOKEN_BYTES = 6;
const TOKEN_ENCODING = "hex";
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 500;
const BYTES_PER_MB = 1024 * 1024;
const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/** `<cache>/<version>/<archive root>/<exe>`: what is run. */
export function runtimeExe(root, version, target, stem) {
  return path.join(
    paths.versionDir(root, version),
    archiveRootName(target, version, stem),
    target.exeName,
  );
}

/** Size shown before the download starts (whole MB, rounded up). */
export const sizeLabel = (sizeBytes) => `${Math.ceil(sizeBytes / BYTES_PER_MB)} MB`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function renameWithRetry(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      // Freshly unpacked executables are often held briefly by antivirus scanners.
      if (attempt >= RENAME_ATTEMPTS || !RETRYABLE_RENAME_CODES.has(error.code)) throw error;
      await sleep(RENAME_RETRY_MS);
    }
  }
}

async function installFresh(ctx) {
  const { version, target, root, env, platform, config, source, say, warn } = ctx;
  const signing = loadPackageConfig();
  const token = crypto.randomBytes(TOKEN_BYTES).toString(TOKEN_ENCODING);
  const archive = paths.downloadPath(root, version, token);
  const partial = paths.partialDir(root, version, token);
  try {
    await source.obtainArchive(ctx, (artifact) =>
      downloadVerified({
        url: artifact.url,
        dest: archive,
        expected: artifact,
        env,
        onStart: (sizeBytes) =>
          sizeBytes === null
            ? say("downloadingNoSize", { version })
            : say("downloading", { version, size: sizeLabel(sizeBytes) }),
        onProgress: (percent) => ctx.progress(percent),
      }),
    );
    say("extracting");
    await extractArchive(archive, partial, { platform, env });
    await fs.promises.rm(archive, { force: true });
    const payload = path.join(partial, archiveRootName(target, version, config.archiveStem));
    if (!fs.existsSync(path.join(payload, target.exeName))) {
      throw new LauncherError("payloadMissing", { file: target.exeName }, EXIT_INSTALL);
    }
    if (target.verifiesSignatures && signing.signerSubject) {
      say("verifying");
      await verifyExecutables(payload, signing.ownExecutables, signing.signerSubject, { env });
    } else if (target.verifiesSignatures) {
      warn("signatureSkipped");
    }
    await renameWithRetry(partial, paths.versionDir(root, version));
  } catch (error) {
    if (error instanceof LauncherError) throw error;
    throw new LauncherError(
      "installFailed",
      { detail: errorDetail(error), dir: root },
      EXIT_INSTALL,
    );
  } finally {
    await fs.promises.rm(archive, { force: true }).catch(() => {});
    await fs.promises.rm(partial, { recursive: true, force: true }).catch(() => {});
  }
}

function removeVersion(root, version) {
  const dir = paths.versionDir(root, version);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    throw new LauncherError("cacheRemoveFailed", { dir, detail: errorDetail(error) }, EXIT_INSTALL);
  }
}

/**
 * Make sure `version` is installed; returns the executable to run.
 * @param {{ version: string, target: object, root: string, env: object, platform: string,
 *           osRelease: string, config: object, source: object, force?: boolean,
 *           say: Function, warn: Function, progress: Function }} ctx `config`: the package
 *   config (package-info.mjs); `source`: the loaded download source; `force` deletes the
 *   cached copy first (--npm-repair)
 */
export async function ensureInstalled(ctx) {
  const { version, target, root, config, force = false } = ctx;
  const exe = runtimeExe(root, version, target, config.archiveStem);
  if (!force && fs.existsSync(exe)) return exe;
  try {
    fs.mkdirSync(root, { recursive: true });
  } catch (error) {
    throw new LauncherError(
      "installFailed",
      { detail: errorDetail(error), dir: root },
      EXIT_INSTALL,
    );
  }
  const lock = await acquireLock(paths.lockPath(root, version), {
    version,
    onWait: () => ctx.say("waitingForLock", { version }),
  });
  try {
    // Another process may have finished the install while we waited for the lock.
    if (!force && fs.existsSync(exe)) return exe;
    // Repair, or a directory without the executable (broken leftover): start over.
    removeVersion(root, version);
    paths.removeLeftovers(root, version);
    await installFresh(ctx);
    paths.removeOtherVersions(root, version);
    ctx.say("installed", { dir: paths.versionDir(root, version) });
    return exe;
  } finally {
    lock.release();
  }
}
