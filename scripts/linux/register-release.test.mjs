import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { artifactPaths } from "./build-packages-core.mjs";
import {
  ADMIN_UPDATES_PATH,
  DAB_ENV,
  MAX_RELEASE_NOTES_LENGTH,
  MAX_SIGNATURE_LENGTH,
  MAIN_ROWS,
  MIN_TOKEN_SECONDS,
  ROWS,
  STATE_SUFFIX,
  artifactBody,
  baseUrlProblems,
  checksumProblems,
  describeFailure,
  endpoint,
  newState,
  notesProblems,
  packageNames,
  plannedRequests,
  redactUrl,
  releaseBody,
  resumedState,
  selectedRows,
  signatureProblems,
  stateProblems,
  statePath,
  summaryLines,
  tokenExpiry,
  tokenProblems,
  uploadTicketProblems,
  uploadUrlBody,
} from "./register-release-core.mjs";
import { checksumsText, parseChecksums } from "./sign-packages-core.mjs";

const VERSION = "0.4.5";
const REVISION = "2";
const NOW = 1_800_000_000;
const BASE_URL = "https://updates.example.test";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const PACKAGES = {
  deb: { name: "stabledge_0.4.5-2_amd64.deb", sizeBytes: 11, sha256: SHA_A, signature: "sig-deb" },
  rpm: { name: "stabledge-0.4.5-2.x86_64.rpm", sizeBytes: 22, sha256: SHA_B, signature: "sig-rpm" },
};
const SHA_C = "c".repeat(64);
const SHA_D = "d".repeat(64);
/** 四行都登时的包：纯终端两个没有更新签名。 */
const ALL_PACKAGES = {
  ...PACKAGES,
  "terminal-deb": {
    name: "stabledge-tui_0.4.5-2_amd64.deb",
    sizeBytes: 33,
    sha256: SHA_C,
    signature: null,
  },
  "terminal-rpm": {
    name: "stabledge-tui-0.4.5-2.x86_64.rpm",
    sizeBytes: 44,
    sha256: SHA_D,
    signature: null,
  },
};
const [DEB_ROW, RPM_ROW, TERMINAL_DEB_ROW, TERMINAL_RPM_ROW] = ROWS;

/** 一个到期时刻给定的令牌；签名那一段是假的，脚本本来就不验。 */
function token(payload) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256" })}.${encode(payload)}.signature`;
}

test("package names are the ones build-packages produces", () => {
  const built = artifactPaths("/release", VERSION, REVISION);
  const names = packageNames(VERSION, REVISION);
  assert.deepEqual(names, {
    deb: path.basename(built.deb),
    rpm: path.basename(built.rpm),
    "terminal-deb": path.basename(built.terminal.deb),
    "terminal-rpm": path.basename(built.terminal.rpm),
  });
  const expected = Object.fromEntries(Object.entries(ALL_PACKAGES).map(([id, p]) => [id, p.name]));
  assert.deepEqual(names, expected);
});

test("only the desktop packages are registered unless terminal rows are asked for", () => {
  assert.deepEqual(
    ROWS.map((row) => [row.id, row.role, row.kind]),
    [
      ["deb", "updater", "deb"],
      ["rpm", "updater", "rpm"],
      ["terminal-deb", "terminal", "deb"],
      ["terminal-rpm", "terminal", "rpm"],
    ],
  );
  assert.deepEqual(selectedRows(false), MAIN_ROWS);
  assert.deepEqual(MAIN_ROWS, [DEB_ROW, RPM_ROW]);
  assert.deepEqual(selectedRows(true), ROWS);
});

test("the token's expiry is read without verifying it", () => {
  assert.equal(tokenExpiry(token({ exp: NOW + 600, scope: "admin" })), NOW + 600);
  assert.equal(tokenExpiry(token({ scope: "admin" })), null);
  assert.equal(tokenExpiry(token({ exp: "soon" })), null);
  assert.equal(tokenExpiry("not-a-token"), null);
  assert.equal(tokenExpiry("a.!!!.c"), null);
  assert.equal(tokenExpiry(undefined), null);
});

test("a missing, opaque, expired or nearly expired token is refused before any request", () => {
  assert.deepEqual(tokenProblems(token({ exp: NOW + MIN_TOKEN_SECONDS }), NOW), []);
  assert.match(tokenProblems(undefined, NOW)[0], new RegExp(DAB_ENV.TOKEN));
  assert.match(tokenProblems("opaque", NOW)[0], /看不出/);
  assert.match(tokenProblems(token({ exp: NOW - 75 }), NOW)[0], /已经过期 1 分 15 秒/);
  const nearlyExpired = token({ exp: NOW + MIN_TOKEN_SECONDS - 1 });
  assert.match(tokenProblems(nearlyExpired, NOW)[0], /只剩 1 分 59 秒/);
});

test("the backend address must be a bare HTTPS origin", () => {
  const problems = (value, extra = {}) => baseUrlProblems({ [DAB_ENV.BASE_URL]: value, ...extra });
  const insecureAllowed = { [DAB_ENV.ALLOW_INSECURE]: "1" };
  assert.deepEqual(problems(BASE_URL), []);
  assert.deepEqual(problems(`${BASE_URL}:8443/`), []);
  assert.match(problems(undefined)[0], new RegExp(DAB_ENV.BASE_URL));
  assert.match(problems("updates.example.test")[0], /不是一个完整的地址/);
  assert.match(problems("http://127.0.0.1:8000")[0], /必须是 HTTPS/);
  assert.deepEqual(problems("http://127.0.0.1:8000", insecureAllowed), []);
  assert.match(problems("ftp://updates.example.test", insecureAllowed)[0], /HTTPS/);
  for (const extra of ["/api", "/?x=1", "/#top"]) {
    assert.match(problems(`${BASE_URL}${extra}`)[0], /只写到主机和端口为止/);
  }
  assert.match(problems("https://user:secret@updates.example.test")[0], /不带路径、参数、账号/);
});

test("endpoints are built under the admin path and segments are escaped", () => {
  assert.equal(endpoint(`${BASE_URL}/`), `${BASE_URL}${ADMIN_UPDATES_PATH}`);
  assert.equal(
    endpoint(BASE_URL, "id-1", "artifacts", "upload-url"),
    `${BASE_URL}${ADMIN_UPDATES_PATH}/id-1/artifacts/upload-url`,
  );
  assert.equal(endpoint(BASE_URL, "../publish"), `${BASE_URL}${ADMIN_UPDATES_PATH}/..%2Fpublish`);
});

test("an upload address is logged without its signed query", () => {
  assert.equal(
    redactUrl("https://bucket.example.test/linux/a.deb?Signature=secret&Expires=1"),
    "https://bucket.example.test/linux/a.deb",
  );
  assert.equal(redactUrl("nonsense"), "<不是地址>");
});

test("request bodies carry exactly the fields the backend requires", () => {
  // 后端不收多余的字段，修订号必须是整数：这里把整个请求体钉死。
  assert.deepEqual(releaseBody({ version: VERSION, revision: REVISION, notes: "fixes" }), {
    version: VERSION,
    release_notes: "fixes",
    update_line: "linux",
    revision: 2,
  });
  // 图形包不带 role：和生产上已经用过的请求体一字不差。
  assert.deepEqual(uploadUrlBody(DEB_ROW, PACKAGES.deb), {
    platform: "linux",
    arch: "x86_64",
    installer_kind: "deb",
    filename: PACKAGES.deb.name,
    content_type: "application/octet-stream",
    size_bytes: 11,
  });
  assert.deepEqual(artifactBody(RPM_ROW, PACKAGES.rpm, "linux/key.rpm"), {
    platform: "linux",
    arch: "x86_64",
    installer_kind: "rpm",
    object_key: "linux/key.rpm",
    filename: PACKAGES.rpm.name,
    sha256: SHA_B,
    signature: "sig-rpm",
    size_bytes: 22,
  });
  // 纯终端包：带 role，不带 signature 这个字段（后端见到就拒绝）。
  const terminalDeb = ALL_PACKAGES["terminal-deb"];
  assert.deepEqual(uploadUrlBody(TERMINAL_DEB_ROW, terminalDeb), {
    platform: "linux",
    arch: "x86_64",
    role: "terminal",
    installer_kind: "deb",
    filename: terminalDeb.name,
    content_type: "application/octet-stream",
    size_bytes: 33,
  });
  const terminalRpm = ALL_PACKAGES["terminal-rpm"];
  assert.deepEqual(artifactBody(TERMINAL_RPM_ROW, terminalRpm, "linux/key-tui.rpm"), {
    platform: "linux",
    arch: "x86_64",
    role: "terminal",
    installer_kind: "rpm",
    object_key: "linux/key-tui.rpm",
    filename: terminalRpm.name,
    sha256: SHA_D,
    size_bytes: 44,
  });
});

test("the dry run lists every request and shows lengths instead of long texts", () => {
  const input = { version: VERSION, revision: REVISION, notes: "fixes" };
  const planned = plannedRequests({ ...input, rows: MAIN_ROWS, packages: PACKAGES });
  assert.equal(planned.length, 5);
  assert.equal(planned[0].body.release_notes, 5);
  const shown = planned.slice(1).map(({ body }) => [body.installer_kind, body.signature ?? null]);
  assert.deepEqual(shown, [
    ["deb", null],
    ["deb", 7],
    ["rpm", null],
    ["rpm", 7],
  ]);

  const all = plannedRequests({ ...input, rows: ROWS, packages: ALL_PACKAGES });
  assert.equal(all.length, 9);
  const terminal = all.slice(5).map(({ what, body }) => [what, body.role, "signature" in body]);
  assert.deepEqual(terminal, [
    ["要 纯终端 deb 的上传地址", "terminal", false],
    ["登记 纯终端 deb（不带 signature）", "terminal", false],
    ["要 纯终端 rpm 的上传地址", "terminal", false],
    ["登记 纯终端 rpm（不带 signature）", "terminal", false],
  ]);
});

test("release notes and signatures are checked against the backend's limits", () => {
  assert.deepEqual(notesProblems("fixes"), []);
  assert.match(notesProblems(" \n")[0], /空的/);
  assert.match(notesProblems("x".repeat(MAX_RELEASE_NOTES_LENGTH + 1))[0], /最多收/);
  assert.deepEqual(signatureProblems(DEB_ROW, "x".repeat(MAX_SIGNATURE_LENGTH)), []);
  assert.match(signatureProblems(DEB_ROW, "")[0], /空的/);
  assert.match(signatureProblems(RPM_ROW, null)[0], /没有更新签名文件/);
  assert.match(signatureProblems(RPM_ROW, "x".repeat(MAX_SIGNATURE_LENGTH + 1))[0], /最多收/);
  // 纯终端包反过来：没有才对，有了（哪怕是空文件）就报。
  assert.deepEqual(signatureProblems(TERMINAL_DEB_ROW, null), []);
  assert.match(signatureProblems(TERMINAL_DEB_ROW, "")[0], /纯终端包不登记更新签名/);
  assert.match(signatureProblems(TERMINAL_RPM_ROW, "sig")[0], /纯终端包不登记更新签名/);
});

test("an upload ticket is used only when it is a plain PUT to a safe address", () => {
  const ticket = {
    object_key: "linux/a.deb",
    upload_url: "https://bucket.example.test/linux/a.deb?Signature=secret",
    method: "PUT",
    required_headers: { "Content-Type": "application/octet-stream" },
  };
  assert.deepEqual(uploadTicketProblems(ticket, {}), []);
  assert.deepEqual(uploadTicketProblems({ ...ticket, required_headers: undefined }, {}), []);
  assert.match(uploadTicketProblems({ ...ticket, object_key: "" }, {})[0], /object_key/);
  assert.match(uploadTicketProblems({ ...ticket, method: "POST" }, {})[0], /只会 PUT/);
  assert.match(uploadTicketProblems({ ...ticket, required_headers: { a: 1 } }, {})[0], /required/);
  assert.match(uploadTicketProblems({ ...ticket, required_headers: ["a"] }, {})[0], /required/);
  const insecure = { ...ticket, upload_url: "http://bucket.example.test/a.deb" };
  assert.match(uploadTicketProblems(insecure, {})[0], /上传地址必须是 HTTPS/);
  assert.deepEqual(uploadTicketProblems(insecure, { [DAB_ENV.ALLOW_INSECURE]: "1" }), []);
  assert.equal(uploadTicketProblems(undefined, {}).length, 3);
});

test("saved progress is reused only for the same backend, version and files", () => {
  const input = { baseUrl: `${BASE_URL}/`, version: VERSION, revision: REVISION };
  const fresh = newState({ ...input, packages: PACKAGES });
  assert.equal(fresh.origin, BASE_URL);
  assert.equal(fresh.releaseId, null);
  assert.deepEqual(fresh.packages.deb, {
    name: PACKAGES.deb.name,
    sha256: SHA_A,
    objectKey: null,
    artifactId: null,
  });
  // 进度文件会留在盘上：只记「做到哪一步了」，不带令牌，也用不着带签名。
  assert.doesNotMatch(JSON.stringify(fresh), /sig-deb|token/i);

  const saved = JSON.parse(JSON.stringify(fresh));
  saved.releaseId = "id-1";
  saved.packages.deb.objectKey = "linux/a.deb";
  assert.deepEqual(stateProblems(saved, fresh), []);
  const elsewhere = { ...saved, origin: "https://other.example.test" };
  assert.match(stateProblems(elsewhere, fresh)[0], /origin/);
  assert.match(stateProblems({ ...saved, revision: "1" }, fresh)[0], /revision/);
  const resigned = { ...PACKAGES, rpm: { ...PACKAGES.rpm, sha256: SHA_A } };
  assert.match(stateProblems(saved, newState({ ...input, packages: resigned }))[0], /rpm 包/);
  assert.deepEqual(stateProblems({ ...saved, format: 99 }, fresh), ["格式不认识"]);
  assert.deepEqual(stateProblems(null, fresh), ["格式不认识"]);

  // 上一次只登了图形包，这一次加上纯终端包：接着同一条草稿补登，传好的不丢。
  const withTerminal = newState({ ...input, packages: ALL_PACKAGES });
  assert.deepEqual(stateProblems(saved, withTerminal), []);
  const resumed = resumedState(saved, withTerminal);
  assert.equal(resumed.releaseId, "id-1");
  assert.equal(resumed.packages.deb.objectKey, "linux/a.deb");
  assert.deepEqual(Object.keys(resumed.packages), ["deb", "rpm", "terminal-deb", "terminal-rpm"]);
  assert.equal(resumed.packages["terminal-rpm"].objectKey, null);
  const otherTerminal = JSON.parse(JSON.stringify(withTerminal));
  otherTerminal.packages["terminal-deb"].sha256 = SHA_A;
  assert.match(stateProblems(otherTerminal, withTerminal)[0], /纯终端 deb 包/);
});

test("the progress file sits beside the signed directory, not inside it", () => {
  const dir = path.resolve("out", "signed");
  assert.equal(statePath(`${dir}${path.sep}`), `${dir}${STATE_SUFFIX}`);
  assert.equal(path.dirname(statePath(dir)), path.dirname(dir));
});

test("packages must be the files listed in SHA256SUMS", () => {
  const entries = Object.values(PACKAGES);
  const listed = parseChecksums(checksumsText(entries));
  assert.deepEqual(Object.fromEntries(listed), {
    [PACKAGES.deb.name]: SHA_A,
    [PACKAGES.rpm.name]: SHA_B,
  });
  assert.deepEqual(checksumProblems(listed, PACKAGES), []);
  const changed = { ...PACKAGES, rpm: { ...PACKAGES.rpm, sha256: SHA_A } };
  assert.match(checksumProblems(listed, changed)[0], /rpm 和校验清单对不上/);
  const onlyDeb = parseChecksums(`${SHA_A}  ${PACKAGES.deb.name}\r\nnot a checksum line\n`);
  assert.deepEqual(checksumProblems(onlyDeb, PACKAGES), [`校验清单里没有 ${PACKAGES.rpm.name}`]);
  // 加上纯终端包时，它们也要在清单里。
  const terminalName = ALL_PACKAGES["terminal-deb"].name;
  assert.match(checksumProblems(listed, ALL_PACKAGES)[0], new RegExp(`没有 ${terminalName}`));
});

test("a failed request is reported with the backend's code and request id", () => {
  const body = { code: "release_exists", message: "already exists", request_id: "req-1" };
  assert.equal(
    describeFailure("建发布记录", 409, body, ""),
    "建发布记录失败（HTTP 409）：release_exists，already exists，请求号 req-1",
  );
  assert.match(describeFailure("上传", 502, null, "<html>Bad Gateway</html>"), /Bad Gateway/);
  assert.equal(describeFailure("上传", 403, null, "x".repeat(900)).length < 400, true);
  assert.match(describeFailure("上传", 500, null, ""), /没有返回内容/);
});

test("the summary shows the draft and how far the backend's own verification is", () => {
  const lines = summaryLines({
    id: "id-1",
    update_line: "linux",
    version: VERSION,
    revision: 2,
    status: "draft",
    artifacts: [
      { installer_kind: "deb", filename: PACKAGES.deb.name, size_bytes: 11, verify_status: "ok" },
      { installer_kind: "rpm", filename: PACKAGES.rpm.name, size_bytes: 22 },
      { role: "terminal", installer_kind: "deb", filename: "tui.deb", size_bytes: 33 },
    ],
  });
  assert.equal(lines.length, 4);
  assert.match(lines[0], /id-1：linux 0\.4\.5 修订 2，状态 draft/);
  assert.match(lines[1], /updater {2}deb .*后端校验：ok/);
  assert.match(lines[2], /后端校验：未知/);
  assert.match(lines[3], /terminal {2}deb {2}tui\.deb/);
});
