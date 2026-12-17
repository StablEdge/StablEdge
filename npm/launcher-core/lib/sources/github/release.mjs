/**
 * The GitHub Release contract of the `github` download source, in one place (pure):
 *
 *   https://github.com/<owner>/<repo>/releases/download/v<version>/<file>
 *
 * - `<version>` is this npm package's version; the tag is `v<version>`.
 * - `<file>` is the terminal archive, named like its single top-level directory plus the
 *   archive extension (e.g. `stabledge-me-tui-0.4.7-windows-x64.zip`, see platform.mjs).
 * - The same release carries `SHA256SUMS.txt` in sha256sum format (`<64 hex>  <file>`, UTF-8
 *   without BOM, LF). Every upload of assets rewrites it whole, listing all assets so far. It is
 *   read first; no line for the archive, no download. Readers tolerate CRLF and trailing spaces,
 *   match file names exactly, and reject a listing that names a file twice.
 *
 * Only the plain `releases/download` redirect is used, never the GitHub API (whose anonymous
 * quota is 60 requests per hour). Integrity: sha256 from the sums file, then Authenticode of our
 * own executables (install.mjs) against the signer written into the package at pack time.
 */

export const RELEASE_HOST = "https://github.com";
export const TAG_PREFIX = "v";
export const SUMS_FILE = "SHA256SUMS.txt";
/** `<owner>/<repo>` as GitHub allows it (owner: letters, digits, dashes; repo not `.` / `..`). */
export const REPOSITORY_PATTERN = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;

const BOM = "\uFEFF";
const LINE_BREAK = /\r?\n/;
/** `<hash><space><space or *><file>`; `*` marks binary mode in sha256sum output. */
const SUMS_LINE = /^([0-9A-Fa-f]{64}) [ *](.+)$/;

/** Download URL of one file of the release for `version`. */
export function assetUrl(repository, version, file) {
  return `${RELEASE_HOST}/${repository}/releases/download/${TAG_PREFIX}${encodeURIComponent(version)}/${encodeURIComponent(file)}`;
}

/** File name of the archive: its top-level directory plus the target's extension. */
export const archiveFileName = (archiveRoot, target) => `${archiveRoot}${target.archiveExtension}`;

/**
 * Parse a sha256sum listing. Lines that do not look like `<hash>  <file>` are skipped; a file
 * listed twice (even with the same hash) makes the whole listing unusable (null): the publisher
 * rewrites the file whole, so a repeat means it was assembled wrong.
 * @returns {Map<string, string> | null} file -> lowercase sha256
 */
export function parseSums(text) {
  const sums = new Map();
  const body = String(text ?? "").startsWith(BOM)
    ? String(text).slice(BOM.length)
    : String(text ?? "");
  for (const line of body.split(LINE_BREAK)) {
    const match = SUMS_LINE.exec(line.trimEnd());
    if (!match) continue;
    const [, hash, file] = match;
    const sha256 = hash.toLowerCase();
    if (sums.has(file)) return null;
    sums.set(file, sha256);
  }
  return sums;
}

/** sha256 of `file` in the listing, or null when it is not listed (or the listing is unusable). */
export function sumsEntry(text, file) {
  return parseSums(text)?.get(file) ?? null;
}
