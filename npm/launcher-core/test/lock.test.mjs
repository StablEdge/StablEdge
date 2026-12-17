import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { acquireLock, isLockStale, LOCK_HEARTBEAT_MS, LOCK_STALE_MS } from "../lib/lock.mjs";

const MINUTE_MS = 60 * 1000;
const FAST = { pollMs: 5, heartbeatMs: 50 };

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-npm-lock-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("staleness boundary", () => {
  const now = 10 * MINUTE_MS;
  assert.equal(isLockStale(now - LOCK_STALE_MS, now), false);
  assert.equal(isLockStale(now - LOCK_STALE_MS - 1, now), true);
  assert.equal(isLockStale(now, now), false);
  assert.equal(isLockStale(now - 2000, now, 1000), true);
});

test("the heartbeat is well inside the stale window", () => {
  assert.ok(LOCK_HEARTBEAT_MS * 4 <= LOCK_STALE_MS);
});

test("acquire creates the file exclusively and release removes it", async () => {
  const file = path.join(dir, "0.4.6.lock");
  const lock = await acquireLock(file, FAST);
  assert.equal(fs.existsSync(file), true);
  assert.equal(fs.readFileSync(file, "utf8"), String(process.pid));
  lock.release();
  assert.equal(fs.existsSync(file), false);
  lock.release();
});

test("a second acquirer waits until the first releases", async () => {
  const file = path.join(dir, "0.4.6.lock");
  const first = await acquireLock(file, FAST);
  let waited = false;
  const second = acquireLock(file, { ...FAST, onWait: () => (waited = true) });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(waited, true);
  first.release();
  const lock = await second;
  assert.equal(fs.existsSync(file), true);
  lock.release();
});

test("a stale lock is taken over", async () => {
  const file = path.join(dir, "0.4.6.lock");
  fs.writeFileSync(file, "99999");
  const old = new Date(Date.now() - LOCK_STALE_MS - MINUTE_MS);
  fs.utimesSync(file, old, old);
  const lock = await acquireLock(file, FAST);
  assert.equal(fs.readFileSync(file, "utf8"), String(process.pid));
  lock.release();
});

test("waiting gives up with lockBusy after the timeout", async () => {
  const file = path.join(dir, "0.4.6.lock");
  fs.writeFileSync(file, "99999");
  await assert.rejects(
    acquireLock(file, { ...FAST, version: "0.4.6", timeoutMs: 20 }),
    (error) => error.key === "lockBusy" && error.params.version === "0.4.6",
  );
});
