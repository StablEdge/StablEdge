/**
 * Download source `github`: read the release's SHA256SUMS.txt, then download the archive it
 * lists (contract in release.mjs). The package's config names the repository:
 *
 *   "source": { "kind": "github", "repository": "<owner>/<repo>" }
 *
 * Source interface (see install.mjs): `MESSAGES` and `obtainArchive(ctx, download)`.
 */
import {
  LauncherError,
  EXIT_FAILURE,
  EXIT_INSTALL,
  EXIT_NETWORK,
  errorDetail,
  isLauncherError,
} from "../../errors.mjs";
import { getText, isSuccess } from "../../http.mjs";
import { LAUNCHER_FIELD, MANIFEST_FILE } from "../../package-info.mjs";
import { archiveRootName } from "../../platform.mjs";
import { archiveFileName, assetUrl, parseSums, REPOSITORY_PATTERN, SUMS_FILE } from "./release.mjs";

export { MESSAGES } from "./messages.mjs";

const HTTP_NOT_FOUND = 404;

/** `<owner>/<repo>` from the package config; a broken value means a broken package. */
export function repositoryOf(config) {
  const repository = config.source?.repository;
  if (typeof repository !== "string" || !REPOSITORY_PATTERN.test(repository)) {
    throw new LauncherError(
      "packageIncomplete",
      { file: `${MANIFEST_FILE}#${LAUNCHER_FIELD}.source.repository` },
      EXIT_INSTALL,
    );
  }
  return repository;
}

/**
 * Fetch SHA256SUMS.txt of the release and return the archive's sha256.
 * @param {{ repository: string, version: string, file: string, env: object,
 *           fetchText?: typeof getText }} input
 */
export async function expectedSha256({ repository, version, file, env, fetchText = getText }) {
  let answer;
  try {
    answer = await fetchText(assetUrl(repository, version, SUMS_FILE), { env });
  } catch (error) {
    if (isLauncherError(error)) throw error;
    const key = error?.proxy ? "proxyFailed" : "releaseUnreachable";
    throw new LauncherError(key, { detail: errorDetail(error) }, EXIT_NETWORK);
  }
  if (answer.status === HTTP_NOT_FOUND) {
    throw new LauncherError("releaseMissing", { version, file: SUMS_FILE }, EXIT_FAILURE);
  }
  if (!isSuccess(answer.status)) {
    throw new LauncherError(
      "releaseHttp",
      { file: SUMS_FILE, status: answer.status },
      EXIT_NETWORK,
    );
  }
  const sums = parseSums(answer.text);
  if (sums === null) {
    throw new LauncherError("sumsDuplicate", { version, sums: SUMS_FILE }, EXIT_FAILURE);
  }
  const sha256 = sums.get(file);
  if (!sha256) {
    throw new LauncherError("sumsMissingEntry", { version, file, sums: SUMS_FILE }, EXIT_FAILURE);
  }
  return sha256;
}

/**
 * @param {{ version: string, target: object, env: object, config: object }} ctx
 * @param {(artifact: { url: string, sha256: string, sizeBytes: null }) => Promise<void>} download
 *   the size is not published; download.mjs takes it from Content-Length
 */
export async function obtainArchive(ctx, download, deps = {}) {
  const { version, target, env, config } = ctx;
  const repository = repositoryOf(config);
  const file = archiveFileName(archiveRootName(target, version, config.archiveStem), target);
  const sha256 = await expectedSha256({ repository, version, file, env, ...deps });
  const artifact = { url: assetUrl(repository, version, file), sha256, sizeBytes: null };
  await download(artifact);
  return artifact;
}
