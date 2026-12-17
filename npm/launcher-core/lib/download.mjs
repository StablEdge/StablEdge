/**
 * Download the archive to a temporary file, hashing while writing. When the size or sha256
 * does not match the manifest (or anything fails), the temporary file is deleted.
 *
 * A source that does not publish the size (GitHub Release) passes `sizeBytes: null`: the size
 * then comes from Content-Length, and without one the download is only capped at
 * MAX_UNKNOWN_SIZE_BYTES (no progress shown). sha256 is always required.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  LauncherError,
  EXIT_NETWORK,
  EXIT_VERIFY,
  errorDetail,
  isLauncherError,
} from "./errors.mjs";
import { get } from "./http.mjs";
import { checkDownload } from "./verify.mjs";

export const CONNECT_TIMEOUT_MS = 30_000;
export const IDLE_TIMEOUT_MS = 60_000;
const HTTP_OK = 200;
/** Signed URLs answer these when they have expired. */
const EXPIRED_STATUSES = new Set([401, 403, 410]);
const HASH_ALGORITHM = "sha256";
const HEX = "hex";
const PERCENT = 100;
const PROGRESS_STEP_PERCENT = 5;
const WRITE_EXCLUSIVE = "wx";
const OVERSIZE_DETAIL = "oversize";
const CONTENT_LENGTH_HEADER = "content-length";
const DECIMAL_DIGITS = /^\d+$/;
/** Upper bound for a download whose size is not known in advance. */
export const MAX_UNKNOWN_SIZE_BYTES = 1024 * 1024 * 1024;

/**
 * Size to verify against: the manifest's, else a valid Content-Length, else null.
 * @param {number | null} manifestSize
 * @param {string | string[] | undefined} contentLength
 */
export function expectedSize(manifestSize, contentLength) {
  if (Number.isSafeInteger(manifestSize) && manifestSize > 0) return manifestSize;
  const raw = String(
    Array.isArray(contentLength) ? contentLength[0] : (contentLength ?? ""),
  ).trim();
  if (!DECIMAL_DIGITS.test(raw)) return null;
  const size = Number(raw);
  return Number.isSafeInteger(size) && size > 0 ? size : null;
}

/**
 * Pipe `stream` into `dest` while counting bytes and hashing; verify against `expected`.
 * Deletes `dest` on any failure. Never touches the network, so tests can feed fake data.
 * @param {import("node:stream").Readable} stream
 * @param {string} dest must not exist yet
 * @param {{ sha256: string, sizeBytes: number | null }} expected `sizeBytes` null: size
 *   unknown, only capped at MAX_UNKNOWN_SIZE_BYTES
 * @param {(percent: number) => void} [onProgress]
 */
export async function saveVerified(stream, dest, expected, onProgress) {
  const hash = crypto.createHash(HASH_ALGORITHM);
  const known = expected.sizeBytes !== null;
  const limit = known ? expected.sizeBytes : MAX_UNKNOWN_SIZE_BYTES;
  let size = 0;
  let reported = 0;
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > limit) {
        callback(new Error(OVERSIZE_DETAIL));
        return;
      }
      hash.update(chunk);
      const percent = known ? Math.floor((size * PERCENT) / limit) : 0;
      if (known && onProgress && percent >= reported + PROGRESS_STEP_PERCENT) {
        reported = percent - (percent % PROGRESS_STEP_PERCENT);
        onProgress(reported);
      }
      callback(null, chunk);
    },
  });
  try {
    await pipeline(stream, meter, fs.createWriteStream(dest, { flags: WRITE_EXCLUSIVE }));
  } catch (error) {
    await removeFile(dest);
    if (size > limit) {
      throw new LauncherError("sizeMismatch", { expected: limit, actual: size }, EXIT_VERIFY);
    }
    throw new LauncherError("downloadFailed", { detail: errorDetail(error) }, EXIT_NETWORK);
  }
  const mismatch = checkDownload(
    { size, sha256: hash.digest(HEX) },
    { sha256: expected.sha256, sizeBytes: known ? expected.sizeBytes : size },
  );
  if (mismatch) {
    await removeFile(dest);
    throw new LauncherError(mismatch.key, mismatch.params, EXIT_VERIFY);
  }
}

/**
 * GET `url` (may be signed and short-lived) and save it verified to `dest`.
 * @param {{ url: string, dest: string, expected: { sha256: string, sizeBytes: number | null },
 *           env: object, onStart?: (sizeBytes: number | null) => void,
 *           onProgress?: (percent: number) => void, fetch?: typeof get }} input `onStart` is
 *   called once the server has answered 200, with the size that will be verified
 */
export async function downloadVerified(input) {
  const { url, dest, expected, env, onStart, onProgress, fetch = get } = input;
  let response;
  try {
    response = await fetch(url, {
      env,
      timeoutMs: CONNECT_TIMEOUT_MS,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
    });
  } catch (error) {
    if (isLauncherError(error)) throw error;
    const key = error?.proxy ? "proxyFailed" : "downloadFailed";
    throw new LauncherError(key, { detail: errorDetail(error) }, EXIT_NETWORK);
  }
  const status = response.statusCode;
  if (status !== HTTP_OK) {
    response.resume();
    const key = EXPIRED_STATUSES.has(status) ? "downloadExpired" : "downloadHttp";
    throw new LauncherError(key, { status }, EXIT_NETWORK);
  }
  const sizeBytes = expectedSize(expected.sizeBytes, response.headers?.[CONTENT_LENGTH_HEADER]);
  onStart?.(sizeBytes);
  await saveVerified(response, dest, { sha256: expected.sha256, sizeBytes }, onProgress);
}

async function removeFile(file) {
  await fs.promises.rm(file, { force: true }).catch(() => {});
}
