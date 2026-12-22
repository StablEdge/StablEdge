import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  countSymlinks,
  nodeBinSymlinkProblems,
  tarCreateArgs,
  verifyUpdaterArchive,
} from "./macos-updater-archive.mjs";

/** 模拟 `.app` 里的便携 Node：`dereferenced` 时 npm / npx 是 Tauri 解引用出的脚本副本。 */
function fakeApp(root, { dereferenced }) {
  const app = path.join(root, "StablEdge.app");
  const node = path.join(app, "Contents", "Resources", "node");
  const npmBin = path.join(node, "lib", "node_modules", "npm", "bin");
  fs.mkdirSync(path.join(node, "bin"), { recursive: true });
  fs.mkdirSync(npmBin, { recursive: true });
  fs.writeFileSync(path.join(node, "bin", "node"), "");
  for (const name of ["npm", "npx"]) {
    const cli = path.join(npmBin, `${name}-cli.js`);
    fs.writeFileSync(cli, "#!/usr/bin/env node\nrequire('../lib/cli.js')(process)\n");
    const link = path.join(node, "bin", name);
    if (dereferenced) fs.copyFileSync(cli, link);
    else fs.symlinkSync(`../lib/node_modules/npm/bin/${name}-cli.js`, link);
  }
  return app;
}

function pack(app, archive) {
  const r = spawnSync("tar", tarCreateArgs(app, archive), {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  assert.equal(r.status, 0, String(r.stderr));
  fs.writeFileSync(`${archive}.sig`, "sig");
}

// 保护清单 §46：updater 包必须用 pkg-macos 修好软链的 .app 重做。
describe("macos-updater-archive", { skip: process.platform !== "darwin" }, () => {
  it("packs the .app under its own name without mac metadata", () => {
    const args = tarCreateArgs("/x/bundle/macos/StablEdge.app", "/x/out.tar.gz");
    assert.deepEqual(args.slice(-3), ["-C", "/x/bundle/macos", "StablEdge.app"]);
    for (const flag of ["--no-xattrs", "--no-mac-metadata", "--no-acls"]) {
      assert.ok(args.includes(flag), flag);
    }
  });

  it("flags dereferenced npm / npx copies", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "updater-test-"));
    try {
      const good = fakeApp(path.join(root, "good"), { dereferenced: false });
      const bad = fakeApp(path.join(root, "bad"), { dereferenced: true });
      assert.deepEqual(nodeBinSymlinkProblems(good), []);
      assert.equal(countSymlinks(good), 2);
      assert.equal(nodeBinSymlinkProblems(bad).length, 2);
      assert.equal(countSymlinks(bad), 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects an archive built before the symlinks were restored, accepts a rebuilt one", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "updater-test-"));
    try {
      const fixed = fakeApp(path.join(root, "fixed"), { dereferenced: false });
      const stale = fakeApp(path.join(root, "stale"), { dereferenced: true });
      const staleArchive = path.join(root, "stale.tar.gz");
      pack(stale, staleArchive);
      const problems = verifyUpdaterArchive(staleArchive, fixed);
      assert.ok(problems.some((p) => p.includes("node/bin/npm")));
      assert.ok(problems.some((p) => p.includes("软链 0 个")));

      const rebuilt = path.join(root, "rebuilt.tar.gz");
      pack(fixed, rebuilt);
      assert.deepEqual(verifyUpdaterArchive(rebuilt, fixed), []);

      // 重做了包却留着旧签名。
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(`${rebuilt}.sig`, old, old);
      assert.ok(verifyUpdaterArchive(rebuilt, fixed).some((p) => p.includes("未重签")));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
