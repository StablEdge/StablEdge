import assert from "node:assert/strict";
import { test } from "node:test";

import { NetworkError } from "../lib/errors.mjs";
import { resolveTarget } from "../lib/platform.mjs";
import { expectedSha256, obtainArchive, repositoryOf } from "../lib/sources/github/index.mjs";
import {
  archiveFileName,
  assetUrl,
  parseSums,
  SUMS_FILE,
  sumsEntry,
} from "../lib/sources/github/release.mjs";

const REPOSITORY = "owner/repo";
const VERSION = "0.4.7";
const FILE = "stabledge-me-tui-0.4.7-windows-x64.zip";
const SHA = "ab".repeat(32);
const OTHER_SHA = "cd".repeat(32);
const SUMS = `${SHA}  ${FILE}\n${OTHER_SHA}  stabledge-me-0.4.7-setup.exe\n`;
const CONFIG = {
  archiveStem: "stabledge-me-tui",
  source: { kind: "github", repository: REPOSITORY },
};

test("release file URLs use the v<version> tag and never the API", () => {
  const url = assetUrl(REPOSITORY, VERSION, FILE);
  assert.equal(url, `https://github.com/owner/repo/releases/download/v0.4.7/${FILE}`);
  assert.equal(url.includes("api.github.com"), false);
  assert.equal(SUMS_FILE, "SHA256SUMS.txt");
  assert.equal(
    assetUrl(REPOSITORY, "0.5.0-beta.1", "a b.zip"),
    "https://github.com/owner/repo/releases/download/v0.5.0-beta.1/a%20b.zip",
  );
});

test("archive file name is the top-level directory plus the target's extension", () => {
  const { target } = resolveTarget("win32", "x64");
  assert.equal(archiveFileName("stabledge-me-tui-0.4.7-windows-x64", target), FILE);
});

test("sha256sum listings: text and binary mode, CRLF, trailing spaces, BOM, junk lines", () => {
  const text = `\uFEFF${SHA.toUpperCase()} *${FILE}  \r\n\r\nnot a line\n${OTHER_SHA}  b.zip \t\n`;
  const sums = parseSums(text);
  assert.equal(sums.get(FILE), SHA);
  assert.equal(sums.get("b.zip"), OTHER_SHA);
  assert.equal(sums.size, 2);
  assert.equal(sumsEntry(text, FILE), SHA);
  assert.equal(sumsEntry(text, "missing.zip"), null);
  assert.equal(sumsEntry(`${SHA} ${FILE}`, FILE), null, "one space is not the format");
  assert.equal(sumsEntry(text, FILE.toUpperCase()), null, "names match exactly");
  assert.equal(sumsEntry(text, `sub/${FILE}`), null, "names match exactly");
});

test("a file listed twice makes the listing unusable, even with the same hash", () => {
  assert.equal(parseSums(`${SHA}  ${FILE}\n${OTHER_SHA}  ${FILE}\n`), null);
  assert.equal(parseSums(`${SHA}  ${FILE}\n${SHA}  ${FILE}\r\n`), null);
  assert.equal(sumsEntry(`${SHA}  ${FILE}\n${SHA}  ${FILE}\n`, FILE), null);
});

const answer =
  (status, text = "") =>
  async () => ({ status, text, headers: {} });

test("the sums file decides the sha256", async () => {
  const urls = [];
  const sha = await expectedSha256({
    repository: REPOSITORY,
    version: VERSION,
    file: FILE,
    env: {},
    fetchText: async (url) => {
      urls.push(url);
      return { status: 200, text: SUMS, headers: {} };
    },
  });
  assert.equal(sha, SHA);
  assert.deepEqual(urls, [`https://github.com/owner/repo/releases/download/v0.4.7/${SUMS_FILE}`]);
});

test("sums failures map to their messages", async () => {
  const input = { repository: REPOSITORY, version: VERSION, file: FILE, env: {} };
  await assert.rejects(
    expectedSha256({ ...input, fetchText: answer(404) }),
    (error) => error.key === "releaseMissing" && error.params.file === SUMS_FILE,
  );
  await assert.rejects(
    expectedSha256({ ...input, fetchText: answer(502) }),
    (error) => error.key === "releaseHttp" && error.params.status === 502,
  );
  await assert.rejects(
    expectedSha256({ ...input, fetchText: answer(200, `${SHA}  other.zip\n`) }),
    (error) => error.key === "sumsMissingEntry" && error.params.file === FILE,
  );
  await assert.rejects(
    expectedSha256({ ...input, fetchText: answer(200, `${SUMS}${SHA}  b.zip\n${SHA}  b.zip\n`) }),
    (error) => error.key === "sumsDuplicate" && error.params.sums === SUMS_FILE,
  );
  await assert.rejects(
    expectedSha256({
      ...input,
      fetchText: async () => {
        throw new NetworkError("ENOTFOUND");
      },
    }),
    (error) => error.key === "releaseUnreachable" && error.params.detail === "ENOTFOUND",
  );
  await assert.rejects(
    expectedSha256({
      ...input,
      fetchText: async () => {
        throw new NetworkError("proxy HTTP 407", { proxy: true });
      },
    }),
    (error) => error.key === "proxyFailed",
  );
});

test("obtainArchive downloads the listed archive with its sha256 and no size", async () => {
  const { target } = resolveTarget("win32", "x64");
  const downloads = [];
  const artifact = await obtainArchive(
    { version: VERSION, target, env: {}, config: CONFIG },
    async (a) => {
      downloads.push(a);
    },
    { fetchText: answer(200, SUMS) },
  );
  const expected = {
    url: `https://github.com/owner/repo/releases/download/v0.4.7/${FILE}`,
    sha256: SHA,
    sizeBytes: null,
  };
  assert.deepEqual(downloads, [expected]);
  assert.deepEqual(artifact, expected);
});

test("nothing is downloaded when the sums file does not list the archive", async () => {
  const { target } = resolveTarget("win32", "x64");
  let called = false;
  await assert.rejects(
    obtainArchive(
      { version: VERSION, target, env: {}, config: CONFIG },
      async () => {
        called = true;
      },
      { fetchText: answer(200, "") },
    ),
    (error) => error.key === "sumsMissingEntry",
  );
  assert.equal(called, false);
});

test("a package without a valid repository is reported as incomplete", () => {
  for (const repository of [undefined, "", "owner", "owner/repo/x", "../x", "a b/c"]) {
    assert.throws(
      () => repositoryOf({ source: { kind: "github", repository } }),
      (error) => error.key === "packageIncomplete" && error.params.file.endsWith("repository"),
      String(repository),
    );
  }
  assert.equal(repositoryOf(CONFIG), REPOSITORY);
});
