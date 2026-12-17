import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";

import {
  downloadVerified,
  expectedSize,
  MAX_UNKNOWN_SIZE_BYTES,
  saveVerified,
} from "../lib/download.mjs";
import { checkDownload } from "../lib/verify.mjs";

const DATA = Buffer.from("fake terminal archive bytes, never downloaded from anywhere");
const SHA = crypto.createHash("sha256").update(DATA).digest("hex");
const CHUNK = 7;

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-npm-download-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function chunks(buffer) {
  const parts = [];
  for (let i = 0; i < buffer.length; i += CHUNK) parts.push(buffer.subarray(i, i + CHUNK));
  return Readable.from(parts);
}

function fakeResponse(statusCode, buffer = DATA, headers = {}) {
  return Object.assign(chunks(buffer), { statusCode, headers });
}

test("checkDownload compares size first, then sha256 (case-insensitive)", () => {
  const expected = { sizeBytes: 3, sha256: "ab".repeat(32) };
  assert.equal(checkDownload({ size: 3, sha256: "AB".repeat(32) }, expected), null);
  assert.equal(checkDownload({ size: 4, sha256: "ab".repeat(32) }, expected).key, "sizeMismatch");
  assert.equal(checkDownload({ size: 3, sha256: "cd".repeat(32) }, expected).key, "hashMismatch");
});

test("a matching download is kept and progress is reported", async () => {
  const dest = path.join(dir, "ok.zip");
  const seen = [];
  await saveVerified(chunks(DATA), dest, { sha256: SHA, sizeBytes: DATA.length }, (p) =>
    seen.push(p),
  );
  assert.deepEqual(fs.readFileSync(dest), DATA);
  assert.ok(seen.length > 0);
  assert.ok(seen.every((p) => p >= 0 && p <= 100));
});

test("a sha256 mismatch deletes the temporary file", async () => {
  const dest = path.join(dir, "bad-hash.zip");
  await assert.rejects(
    saveVerified(chunks(DATA), dest, { sha256: "0".repeat(64), sizeBytes: DATA.length }),
    (error) => error.key === "hashMismatch",
  );
  assert.equal(fs.existsSync(dest), false);
});

test("a short download deletes the temporary file", async () => {
  const dest = path.join(dir, "short.zip");
  await assert.rejects(
    saveVerified(chunks(DATA), dest, { sha256: SHA, sizeBytes: DATA.length + 10 }),
    (error) => error.key === "sizeMismatch" && error.params.actual === DATA.length,
  );
  assert.equal(fs.existsSync(dest), false);
});

test("an oversized download is cut off and deleted", async () => {
  const dest = path.join(dir, "long.zip");
  await assert.rejects(
    saveVerified(chunks(DATA), dest, { sha256: SHA, sizeBytes: DATA.length - 10 }),
    (error) => error.key === "sizeMismatch",
  );
  assert.equal(fs.existsSync(dest), false);
});

test("a stream error deletes the temporary file", async () => {
  const dest = path.join(dir, "broken.zip");
  const broken = new Readable({
    read() {
      this.destroy(new Error("ECONNRESET"));
    },
  });
  await assert.rejects(
    saveVerified(broken, dest, { sha256: SHA, sizeBytes: DATA.length }),
    (error) => error.key === "downloadFailed",
  );
  assert.equal(fs.existsSync(dest), false);
});

test("downloadVerified maps HTTP failures without touching the network", async () => {
  const expected = { sha256: SHA, sizeBytes: DATA.length };
  const dest = path.join(dir, "http.zip");
  await assert.rejects(
    downloadVerified({
      url: "https://x.test/a",
      dest,
      expected,
      env: {},
      fetch: async () => fakeResponse(403),
    }),
    (error) => error.key === "downloadExpired",
  );
  await assert.rejects(
    downloadVerified({
      url: "https://x.test/a",
      dest,
      expected,
      env: {},
      fetch: async () => fakeResponse(500),
    }),
    (error) => error.key === "downloadHttp" && error.params.status === 500,
  );
  assert.equal(fs.existsSync(dest), false);
  await downloadVerified({
    url: "https://x.test/a",
    dest,
    expected,
    env: {},
    fetch: async () => fakeResponse(200),
  });
  assert.deepEqual(fs.readFileSync(dest), DATA);
});

test("the size to verify: manifest first, then a valid Content-Length, else unknown", () => {
  assert.equal(expectedSize(10, "20"), 10);
  assert.equal(expectedSize(null, "20"), 20);
  assert.equal(expectedSize(null, ["20"]), 20);
  for (const header of [undefined, "", "0", "-5", "1e3", "12abc", " "]) {
    assert.equal(expectedSize(null, header), null, String(header));
  }
  assert.equal(MAX_UNKNOWN_SIZE_BYTES, 1024 * 1024 * 1024);
});

test("without a published size, Content-Length is verified and reported at start", async () => {
  const dest = path.join(dir, "github.zip");
  const starts = [];
  const expected = { sha256: SHA, sizeBytes: null };
  await downloadVerified({
    url: "https://x.test/a",
    dest,
    expected,
    env: {},
    onStart: (size) => starts.push(size),
    fetch: async () => fakeResponse(200, DATA, { "content-length": String(DATA.length) }),
  });
  assert.deepEqual(starts, [DATA.length]);
  assert.deepEqual(fs.readFileSync(dest), DATA);
  fs.rmSync(dest);
  await assert.rejects(
    downloadVerified({
      url: "https://x.test/a",
      dest,
      expected,
      env: {},
      fetch: async () => fakeResponse(200, DATA, { "content-length": String(DATA.length + 1) }),
    }),
    (error) => error.key === "sizeMismatch",
  );
  assert.equal(fs.existsSync(dest), false);
});

test("without any size, only sha256 decides and no progress is shown", async () => {
  const dest = path.join(dir, "nosize.zip");
  const starts = [];
  const seen = [];
  await downloadVerified({
    url: "https://x.test/a",
    dest,
    expected: { sha256: SHA, sizeBytes: null },
    env: {},
    onStart: (size) => starts.push(size),
    onProgress: (p) => seen.push(p),
    fetch: async () => fakeResponse(200),
  });
  assert.deepEqual(starts, [null]);
  assert.deepEqual(seen, []);
  assert.deepEqual(fs.readFileSync(dest), DATA);
  const other = path.join(dir, "nosize-bad.zip");
  await assert.rejects(
    saveVerified(chunks(DATA), other, { sha256: "0".repeat(64), sizeBytes: null }),
    (error) => error.key === "hashMismatch",
  );
  assert.equal(fs.existsSync(other), false);
});
