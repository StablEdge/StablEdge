import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ADMIN_UPDATES_PATH,
  DAB_ENV,
  MAIN_ROWS,
  ROWS,
  RegisterError,
  newState,
  packageNames,
} from "./register-release-core.mjs";
import { ensureArtifact, ensureRelease, getRelease } from "./register-release-steps.mjs";
import {
  RELEASE_ID,
  UPLOAD_SECRET,
  adminToken,
  sent,
  startBackend,
} from "./register-release-testkit.mjs";

const VERSION = "0.4.5";
const REVISION = "2";
const TOKEN_SECONDS = 3600;
// rpm 给大一点：要分好几块才发得完，上传进度那一段才走得到。
const CONTENT = {
  deb: Buffer.from("deb bytes"),
  rpm: Buffer.alloc(200_000, 7),
  "terminal-deb": Buffer.from("terminal deb bytes"),
  "terminal-rpm": Buffer.from("terminal rpm bytes"),
};

/** 几个临时文件当安装包，加上一次登记要用的上下文。rows 默认只有图形包。 */
function setup(t, backend, { secondsLeft = TOKEN_SECONDS, rows = MAIN_ROWS } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "register-release-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const names = packageNames(VERSION, REVISION);
  const packages = {};
  for (const { id, role } of rows) {
    const file = path.join(dir, names[id]);
    fs.writeFileSync(file, CONTENT[id]);
    const sha256 = createHash("sha256").update(CONTENT[id]).digest("hex");
    const sizeBytes = CONTENT[id].length;
    const signature = role === "terminal" ? null : `sig-${id}`;
    packages[id] = { name: names[id], file, sizeBytes, sha256, signature };
  }
  const ctx = {
    baseUrl: backend.url,
    token: adminToken(secondsLeft),
    env: { [DAB_ENV.ALLOW_INSECURE]: "1" },
    version: VERSION,
    revision: REVISION,
    notes: "fixes",
    rows,
    state: newState({ baseUrl: backend.url, version: VERSION, revision: REVISION, packages }),
    saves: 0,
    lines: [],
  };
  ctx.save = () => {
    ctx.saves += 1;
  };
  ctx.log = (line) => ctx.lines.push(line);
  return { ctx, packages };
}

async function registerBoth(ctx, packages, reupload = false) {
  const release = await ensureRelease(ctx);
  for (const row of ctx.rows) await ensureArtifact(ctx, release, row, packages[row.id], reupload);
}

test("a first run creates the draft, uploads both packages and registers them", async (t) => {
  const backend = await startBackend(t);
  const { ctx, packages } = setup(t, backend);
  await registerBoth(ctx, packages);

  assert.equal(ctx.state.releaseId, RELEASE_ID);
  assert.equal(backend.release.revision, 2);
  assert.equal(backend.release.update_line, "linux");
  for (const { id: kind } of MAIN_ROWS) {
    const upload = backend.uploads.get(`/bucket/${packages[kind].name}`);
    assert.deepEqual(upload.bytes, CONTENT[kind]);
    assert.equal(upload.headers["content-length"], String(CONTENT[kind].length));
    assert.equal(upload.headers["content-type"], "application/octet-stream");
    assert.equal(ctx.state.packages[kind].objectKey, `linux/${packages[kind].name}`);
    assert.equal(ctx.state.packages[kind].artifactId, `artifact-${kind}`);
  }
  assert.deepEqual(
    backend.release.artifacts.map((artifact) => [
      artifact.installer_kind,
      artifact.sha256,
      artifact.signature,
      artifact.object_key,
    ]),
    MAIN_ROWS.map(({ id: kind }) => [
      kind,
      packages[kind].sha256,
      `sig-${kind}`,
      `linux/${packages[kind].name}`,
    ]),
  );
  // 令牌只给管理接口；直传的地址本身就是凭据，令牌不能跟着发到存储那边去。
  for (const request of backend.requests) {
    assert.equal(request.auth, request.method === "PUT" ? null : `Bearer ${ctx.token}`);
  }
  assert.equal(sent(backend, "POST", "/publish").length, 0);
  assert.doesNotMatch(ctx.lines.join("\n"), new RegExp(UPLOAD_SECRET));
  assert.match(ctx.lines.join("\n"), / 100%/);
  assert.equal((await getRelease(ctx)).artifacts.length, 2);
  // 没要纯终端行时，请求里一个 role 都不带：后端还没上带 role 的版本时也能登。
  assert.equal(
    backend.requests.some((request) => request.body && "role" in request.body),
    false,
  );
});

test("terminal rows are registered with role=terminal and without a signature", async (t) => {
  const backend = await startBackend(t);
  const { ctx, packages } = setup(t, backend, { rows: ROWS });
  await registerBoth(ctx, packages);
  assert.deepEqual(
    backend.release.artifacts.map((artifact) => [
      artifact.id,
      artifact.role ?? "updater",
      artifact.installer_kind,
      "signature" in artifact,
      artifact.filename,
    ]),
    ROWS.map((row) => [
      `artifact-${row.id}`,
      row.role,
      row.kind,
      row.role === "updater",
      packages[row.id].name,
    ]),
  );
  const tickets = sent(backend, "POST", "/upload-url").map((request) => request.body.role ?? null);
  assert.deepEqual(tickets, [null, null, "terminal", "terminal"]);

  // 再跑一次：同一个包类型的图形行和纯终端行各认各的，不串。
  const before = backend.requests.length;
  await registerBoth(ctx, packages);
  assert.equal(backend.requests.length, before + 1);
  assert.equal(ctx.state.packages["terminal-deb"].artifactId, "artifact-terminal-deb");
});

test("a draft with only the desktop rows gets the terminal rows added later", async (t) => {
  const backend = await startBackend(t);
  const main = setup(t, backend);
  await registerBoth(main.ctx, main.packages);
  const all = setup(t, backend, { rows: ROWS });
  all.ctx.state.releaseId = main.ctx.state.releaseId;
  // 图形包是同一个文件、同一个签名：认作已登记，只补传、补登纯终端两行。
  await registerBoth(all.ctx, all.packages);
  assert.equal(backend.release.artifacts.length, 4);
  assert.equal(sent(backend, "PUT", "").length, 4);
  assert.match(all.ctx.lines.join("\n"), /stabledge_.*\.deb 已经登记过/);
});

test("a run that stopped after an upload resumes without uploading again", async (t) => {
  const backend = await startBackend(t, { rejectRegister: 1 });
  const { ctx, packages } = setup(t, backend);
  await assert.rejects(registerBoth(ctx, packages), (err) => {
    assert.equal(err instanceof RegisterError, true);
    assert.match(err.message, /登记 .*\.deb失败（HTTP 401）：desktop_admin_unauthorized/);
    return true;
  });
  // 停下的时候进度已经记到「deb 传完了、还没登记」。
  assert.equal(ctx.state.packages.deb.objectKey, `linux/${packages.deb.name}`);
  assert.equal(ctx.state.packages.deb.artifactId, null);
  assert.equal(ctx.saves, 2);

  await registerBoth(ctx, packages);
  assert.equal(sent(backend, "POST", ADMIN_UPDATES_PATH).length, 1);
  assert.equal(sent(backend, "PUT", ".deb").length, 1);
  assert.equal(sent(backend, "PUT", ".rpm").length, 1);
  assert.equal(backend.release.artifacts.length, 2);
  assert.match(ctx.lines.join("\n"), /上一次已经传完，不再传/);

  // 第三次运行只读一下记录；--reupload 也不会动已经登记好的包。
  const requestsBefore = backend.requests.length;
  await registerBoth(ctx, packages, true);
  assert.equal(sent(backend, "PUT", "").length, 2);
  assert.equal(backend.requests.length, requestsBefore + 1);
});

test("an existing draft for the same version and revision is adopted", async (t) => {
  const existing = {
    id: RELEASE_ID,
    version: VERSION,
    revision: 2,
    update_line: "linux",
    release_notes: "written in the admin page",
    status: "draft",
    artifacts: [],
  };
  const backend = await startBackend(t, { existing });
  const { ctx, packages } = setup(t, backend);
  await registerBoth(ctx, packages);
  assert.equal(ctx.state.releaseId, RELEASE_ID);
  assert.equal(backend.release.release_notes, "written in the admin page");
  assert.equal(backend.release.artifacts.length, 2);
});

test("a published record or a different package already on the draft stops the run", async (t) => {
  const published = { id: RELEASE_ID, version: VERSION, revision: 2, status: "published" };
  const first = await startBackend(t, { existing: { ...published, artifacts: [] } });
  const one = setup(t, first);
  await assert.rejects(registerBoth(one.ctx, one.packages), /不是草稿的发布记录.*先加修订号/);

  // 进度里记着的记录后来被人发布了：也不能再往上登记。
  one.ctx.state.releaseId = RELEASE_ID;
  await assert.rejects(registerBoth(one.ctx, one.packages), /状态是 published，不是草稿/);
  assert.equal(first.uploads.size, 0);

  const other = { platform: "linux", installer_kind: "deb", sha256: "0".repeat(64), filename: "x" };
  const draft = { ...published, status: "draft", artifacts: [other] };
  const second = await startBackend(t, { existing: draft });
  const two = setup(t, second);
  await assert.rejects(registerBoth(two.ctx, two.packages), /已经登记了一个 deb 包（x）/);
  assert.equal(second.uploads.size, 0);

  // 草稿上已有的是纯终端 deb：和图形 deb 不是同一行，不拦图形包。
  const terminalOnly = { ...other, role: "terminal" };
  const third = await startBackend(t, {
    existing: { ...published, status: "draft", artifacts: [terminalOnly] },
  });
  const three = setup(t, third);
  await registerBoth(three.ctx, three.packages);
  assert.equal(third.release.artifacts.length, 3);
});

test("an expired token stops the run before anything is sent", async (t) => {
  const backend = await startBackend(t);
  const { ctx, packages } = setup(t, backend, { secondsLeft: -5 });
  await assert.rejects(registerBoth(ctx, packages), /建发布记录之前：.*已经过期.*换一个新令牌/);
  assert.equal(backend.requests.length, 0);
  assert.equal(ctx.saves, 0);
});
