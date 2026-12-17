/**
 * Cross-process lock for the first install of one version: `<cache>/<version>.lock`, created
 * with the exclusive `wx` flag. The holder touches the file every LOCK_HEARTBEAT_MS; a lock
 * whose mtime is older than LOCK_STALE_MS belongs to a crashed process and is taken over.
 */
import fs from "node:fs";

import { LauncherError, EXIT_INSTALL } from "./errors.mjs";

export const LOCK_HEARTBEAT_MS = 15_000;
export const LOCK_STALE_MS = 2 * 60 * 1000;
export const LOCK_POLL_MS = 1000;
/** Give up waiting for another installer after this long (a slow 250 MB download fits). */
export const LOCK_WAIT_TIMEOUT_MS = 60 * 60 * 1000;
const CREATE_EXCLUSIVE = "wx";
const ALREADY_EXISTS = "EEXIST";
const NOT_FOUND = "ENOENT";

/** Whether a lock last touched at `mtimeMs` is stale at `nowMs`. Pure. */
export function isLockStale(mtimeMs, nowMs, staleMs = LOCK_STALE_MS) {
  return nowMs - mtimeMs > staleMs;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tryCreate(file) {
  try {
    const fd = fs.openSync(file, CREATE_EXCLUSIVE);
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
    return true;
  } catch (error) {
    if (error.code === ALREADY_EXISTS) return false;
    throw error;
  }
}

/** mtime of the lock, or null when it disappeared meanwhile. */
function lockMtime(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch (error) {
    if (error.code === NOT_FOUND) return null;
    throw error;
  }
}

/** Remove a stale lock; re-checks staleness right before unlinking to narrow the race. */
function removeIfStale(file, staleMs, now) {
  const mtime = lockMtime(file);
  if (mtime === null || !isLockStale(mtime, now(), staleMs)) return;
  try {
    fs.unlinkSync(file);
  } catch (error) {
    if (error.code !== NOT_FOUND) throw error;
  }
}

/**
 * Acquire the lock, waiting for another holder if needed.
 * @param {string} file
 * @param {{ version: string, staleMs?: number, pollMs?: number, timeoutMs?: number,
 *           heartbeatMs?: number, now?: () => number, onWait?: () => void }} [options]
 * @returns {Promise<{ release: () => void }>}
 */
export async function acquireLock(file, options = {}) {
  const {
    version = "",
    staleMs = LOCK_STALE_MS,
    pollMs = LOCK_POLL_MS,
    timeoutMs = LOCK_WAIT_TIMEOUT_MS,
    heartbeatMs = LOCK_HEARTBEAT_MS,
    now = Date.now,
    onWait,
  } = options;
  const started = now();
  let waited = false;
  while (!tryCreate(file)) {
    removeIfStale(file, staleMs, now);
    if (now() - started > timeoutMs) {
      throw new LauncherError("lockBusy", { version }, EXIT_INSTALL);
    }
    if (!waited && onWait) onWait();
    waited = true;
    await sleep(pollMs);
  }
  const heartbeat = setInterval(() => touch(file), heartbeatMs);
  heartbeat.unref();
  return {
    release() {
      clearInterval(heartbeat);
      try {
        fs.unlinkSync(file);
      } catch {
        // Already gone (taken over as stale); nothing to release.
      }
    },
  };
}

function touch(file) {
  const time = new Date();
  try {
    fs.utimesSync(file, time, time);
  } catch {
    // The next heartbeat retries; a missing lock just means another process took over.
  }
}
