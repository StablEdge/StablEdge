/**
 * register-release 的纯逻辑：令牌还剩多久、每个请求带什么、进度文件和这一次对不对得上。
 * 不读盘、不联网。字段照后端更新接口的请求格式：那边遇到不认识的字段直接拒绝，所以这里只带必填的，
 * 投放比例之类留给后端的默认值，由发布的人在管理端调。
 */
import path from "node:path";

import { artifactPaths } from "./build-packages-core.mjs";
import { PKG_KIND } from "./package-constants.mjs";

export const LOG_PREFIX = "[register-release]";
/** 管理接口的路径，接在后端地址后面。 */
export const ADMIN_UPDATES_PATH = "/api/v1/desktop-agent/admin/updates";
export const DAB_ENV = Object.freeze({
  /** 后端地址，只到主机（和端口）为止，例如 https://<主机>。 */
  BASE_URL: "STABLEDGE_DAB_ADMIN_URL",
  /** 管理员令牌。只从这里读：放进命令行参数会留在 shell 历史和进程列表里。 */
  TOKEN: "STABLEDGE_DAB_ADMIN_TOKEN",
  /** "1" 时允许非 HTTPS 的地址，只给本地联调用。 */
  ALLOW_INSECURE: "STABLEDGE_DAB_ALLOW_INSECURE",
});
export const UPDATE_LINE = "linux";
export const PLATFORM = "linux";
/** 后端对 Linux 只收这一种架构。 */
export const ARCH = "x86_64";
export const UPLOAD_CONTENT_TYPE = "application/octet-stream";
export const UPLOAD_METHOD = "PUT";
export const MAX_SIGNATURE_LENGTH = 4096;
export const MAX_RELEASE_NOTES_LENGTH = 20_000;
/** 每次带令牌的调用之前，令牌至少还要剩这么久：留出请求来回和两边时钟差的余量。 */
export const MIN_TOKEN_SECONDS = 120;
export const STATE_SUFFIX = ".register-state.json";
export const STATE_FORMAT = 1;
/**
 * 产物角色（后端的 role）。图形包是 updater：应用内更新取的就是它，要带更新签名；纯终端包是 terminal：
 * 只给纯终端版的更新通道和官网下载，不带更新签名（后端不收），靠 GPG 签名和校验清单。
 */
export const ROLE = Object.freeze({ UPDATER: "updater", TERMINAL: "terminal" });
/**
 * 一次登记最多这四行。id 也是进度文件里的键：图形包沿用原来的 deb、rpm，老进度文件照样认。
 * 纯终端两行要等后端带 role 的版本上线才能登，所以默认只登图形包（MAIN_ROWS）。
 */
export const ROWS = Object.freeze([
  Object.freeze({ id: "deb", role: ROLE.UPDATER, kind: PKG_KIND.DEB }),
  Object.freeze({ id: "rpm", role: ROLE.UPDATER, kind: PKG_KIND.RPM }),
  Object.freeze({ id: "terminal-deb", role: ROLE.TERMINAL, kind: PKG_KIND.DEB }),
  Object.freeze({ id: "terminal-rpm", role: ROLE.TERMINAL, kind: PKG_KIND.RPM }),
]);
export const MAIN_ROWS = Object.freeze(ROWS.filter((row) => row.role === ROLE.UPDATER));

/** 这一次要登记哪几行：withTerminal 为真时连纯终端包一起。 */
export function selectedRows(withTerminal) {
  return withTerminal ? ROWS : MAIN_ROWS;
}

/** 给人看的叫法：图形包就叫 deb、rpm，纯终端包前面加「纯终端」。 */
export function rowLabel(row) {
  return row.role === ROLE.TERMINAL ? `纯终端 ${row.kind}` : row.kind;
}

/** 后端记录里的一条产物是不是这一行：同平台、同包类型、同角色（老记录没有 role，就是 updater）。 */
export function isRowArtifact(artifact, row) {
  return (
    artifact.platform === PLATFORM &&
    artifact.installer_kind === row.kind &&
    (artifact.role ?? ROLE.UPDATER) === row.role
  );
}

/** 脚本自己判断出来的失败（参数不对、检查不过、后端拒绝）：带着退出码，报一句话，不打调用栈。 */
export class RegisterError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const FLAG_ON = "1";
const SECURE_PROTOCOL = "https:";
const INSECURE_PROTOCOL = "http:";
const JWT_PARTS = 3;
const SECONDS_PER_MINUTE = 60;
const ERROR_TEXT_LIMIT = 300;

/** 四个包在签名产物目录里的文件名，键是 ROWS 的 id。和出包脚本用同一个算法，改名规则只有一处。 */
export function packageNames(version, revision) {
  const paths = artifactPaths("", version, revision);
  const built = {
    deb: paths.deb,
    rpm: paths.rpm,
    "terminal-deb": paths.terminal[PKG_KIND.DEB],
    "terminal-rpm": paths.terminal[PKG_KIND.RPM],
  };
  return Object.fromEntries(ROWS.map((row) => [row.id, path.basename(built[row.id])]));
}

/**
 * 令牌的到期时刻（Unix 秒）。只解开来看到期时间，不验签名：验不验得过是后端的事，
 * 这里只为了在动手之前就知道它够不够用。解不开或没写到期时间返回 null。
 */
export function tokenExpiry(token) {
  const parts = String(token ?? "").split(".");
  if (parts.length !== JWT_PARTS) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf-8"));
    return Number.isFinite(payload?.exp) ? payload.exp : null;
  } catch {
    return null;
  }
}

/** 令牌现在能不能用来发下一个请求；返回问题清单，空的就是能。 */
export function tokenProblems(token, nowSeconds) {
  if (!token) return [`没有设置环境变量 ${DAB_ENV.TOKEN}（管理员令牌）`];
  const expiry = tokenExpiry(token);
  if (expiry === null) return [`${DAB_ENV.TOKEN} 不是带到期时间的令牌，看不出它还能用多久`];
  const left = Math.floor(expiry - nowSeconds);
  if (left <= 0) return [`${DAB_ENV.TOKEN} 已经过期 ${formatDuration(-left)}`];
  if (left < MIN_TOKEN_SECONDS) {
    const floor = formatDuration(MIN_TOKEN_SECONDS);
    return [`${DAB_ENV.TOKEN} 只剩 ${formatDuration(left)}，不到 ${floor}`];
  }
  return [];
}

export function formatDuration(seconds) {
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  const rest = seconds % SECONDS_PER_MINUTE;
  return minutes > 0 ? `${minutes} 分 ${rest} 秒` : `${rest} 秒`;
}

/** 一个地址能不能用：必须是 HTTPS，除非显式放开（本地联调）。返回问题或 null。 */
export function urlProblem(text, what, env) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return `${what}不是一个完整的地址`;
  }
  if (url.protocol === SECURE_PROTOCOL) return null;
  if (url.protocol === INSECURE_PROTOCOL && env[DAB_ENV.ALLOW_INSECURE] === FLAG_ON) return null;
  return `${what}必须是 HTTPS；本地联调要显式设置 ${DAB_ENV.ALLOW_INSECURE}=1`;
}

/** 后端地址合不合规矩；返回问题清单。 */
export function baseUrlProblems(env) {
  const text = env[DAB_ENV.BASE_URL];
  if (!text) return [`没有设置环境变量 ${DAB_ENV.BASE_URL}（后端地址）`];
  const problem = urlProblem(text, DAB_ENV.BASE_URL, env);
  if (problem) return [problem];
  const url = new URL(text);
  // 只收到主机为止：路径由这里拼，免得多一段少一段时请求落到别的接口上。
  const bare = url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password;
  return bare ? [] : [`${DAB_ENV.BASE_URL} 只写到主机和端口为止，不带路径、参数、账号`];
}

/** 管理接口下某一段的完整地址。 */
export function endpoint(baseUrl, ...segments) {
  const tail = segments.map((segment) => `/${encodeURIComponent(segment)}`).join("");
  return `${new URL(baseUrl).origin}${ADMIN_UPDATES_PATH}${tail}`;
}

/** 给人看的地址：去掉参数。上传地址的参数里带着临时签名，不能进日志。 */
export function redactUrl(text) {
  try {
    const url = new URL(text);
    return `${url.origin}${url.pathname}`;
  } catch {
    return "<不是地址>";
  }
}

export function notesProblems(notes) {
  if (notes.trim() === "") return ["更新说明是空的"];
  if (notes.length > MAX_RELEASE_NOTES_LENGTH) {
    return [`更新说明有 ${notes.length} 个字符，后端最多收 ${MAX_RELEASE_NOTES_LENGTH}`];
  }
  return [];
}

/** 建发布记录的请求体。修订号在后端是整数，传字符串会被拒绝。 */
export function releaseBody({ version, revision, notes }) {
  return {
    version,
    release_notes: notes,
    update_line: UPDATE_LINE,
    revision: Number(revision),
  };
}

/**
 * 一行落在哪：平台、架构、包类型，纯终端包再带 role。图形包不带 role（后端默认就是 updater），
 * 请求体和生产上已经用过的一字不差，后端还没上带 role 的版本时也能照常登记。
 */
function target(row) {
  const role = row.role === ROLE.TERMINAL ? { role: ROLE.TERMINAL } : {};
  return { platform: PLATFORM, arch: ARCH, ...role, installer_kind: row.kind };
}

/** 要上传地址的请求体。 */
export function uploadUrlBody(row, pkg) {
  return {
    ...target(row),
    filename: pkg.name,
    content_type: UPLOAD_CONTENT_TYPE,
    size_bytes: pkg.sizeBytes,
  };
}

/** 登记一个包的请求体。signature 是更新签名文件的全文；纯终端包不带这个字段（带了后端拒绝）。 */
export function artifactBody(row, pkg, objectKey) {
  const signature = row.role === ROLE.TERMINAL ? {} : { signature: pkg.signature };
  return {
    ...target(row),
    object_key: objectKey,
    filename: pkg.name,
    sha256: pkg.sha256,
    ...signature,
    size_bytes: pkg.sizeBytes,
  };
}

/**
 * 将要带令牌发出的请求，给 --dry-run 列出来看：[{ what, body }]。
 * 更新说明和签名只给长度：一个可能很长，一个是一大段编码，列出来没法看。
 */
export function plannedRequests({ version, revision, notes, rows, packages }) {
  const release = { ...releaseBody({ version, revision, notes }), release_notes: notes.length };
  const planned = [{ what: "建发布记录（release_notes 只列长度）", body: release }];
  for (const row of rows) {
    const pkg = packages[row.id];
    const label = rowLabel(row);
    planned.push({ what: `要 ${label} 的上传地址`, body: uploadUrlBody(row, pkg) });
    const body = artifactBody(row, pkg, "<后端给的 object_key>");
    if ("signature" in body) {
      planned.push({
        what: `登记 ${label}（signature 只列长度）`,
        body: { ...body, signature: pkg.signature.length },
      });
    } else {
      planned.push({ what: `登记 ${label}（不带 signature）`, body });
    }
  }
  return planned;
}

/** 后端给的上传凭据能不能照着用；返回问题清单。不认识的方式不猜着传。 */
export function uploadTicketProblems(ticket, env) {
  const problems = [];
  if (typeof ticket?.object_key !== "string" || ticket.object_key === "") {
    problems.push("没有 object_key");
  }
  if (ticket?.method !== UPLOAD_METHOD) {
    problems.push(`上传方式是 ${JSON.stringify(ticket?.method)}，本脚本只会 ${UPLOAD_METHOD}`);
  }
  const urlIssue = urlProblem(ticket?.upload_url ?? "", "上传地址", env);
  if (urlIssue) problems.push(urlIssue);
  const headers = ticket?.required_headers ?? {};
  const headersOk =
    typeof headers === "object" &&
    !Array.isArray(headers) &&
    Object.values(headers).every((value) => typeof value === "string");
  if (!headersOk) problems.push("required_headers 不是「名字到字符串」的表");
  return problems;
}

/**
 * 一行的更新签名能不能登记；返回问题清单。验不验得过在这之前另查。
 * signature 是更新签名文件的全文，没有这个文件给 null。图形包必须有；纯终端包必须没有：
 * 后端不收，有了说明拿错了文件或者签错了包。
 */
export function signatureProblems(row, signature) {
  if (row.role === ROLE.TERMINAL) {
    return signature === null ? [] : ["纯终端包不登记更新签名，旁边却有更新签名文件"];
  }
  if (signature === null) return ["没有更新签名文件"];
  if (signature === "") return ["更新签名文件是空的"];
  if (signature.length > MAX_SIGNATURE_LENGTH) {
    return [`更新签名有 ${signature.length} 个字符，后端最多收 ${MAX_SIGNATURE_LENGTH}`];
  }
  return [];
}

/** 进度文件的位置：和签名产物目录并排，不放进目录里（那个目录会原样上传到官网）。 */
export function statePath(dir) {
  return `${path.resolve(dir)}${STATE_SUFFIX}`;
}

/** 一次登记的进度。不存令牌和上传地址。packages 的键是这一次要登记的那几行的 id。 */
export function newState({ baseUrl, version, revision, packages }) {
  const entries = Object.entries(packages).map(([id, pkg]) => [
    id,
    { name: pkg.name, sha256: pkg.sha256, objectKey: null, artifactId: null },
  ]);
  return {
    format: STATE_FORMAT,
    origin: new URL(baseUrl).origin,
    version,
    revision,
    releaseId: null,
    packages: Object.fromEntries(entries),
  };
}

/**
 * 盘上的进度文件是不是这一次的（同一个后端、同一个版本和修订号、两次都有的包是同一个文件）。
 * 返回问题清单；对不上就不能接着做，否则会把这一次的文件登记到上一次的记录上。
 * 只有一边有的行不算对不上：上一次只登了图形包、这一次加上纯终端包，接着同一条草稿往下登。
 */
export function stateProblems(saved, fresh) {
  if (saved?.format !== STATE_FORMAT) return ["格式不认识"];
  const problems = [];
  for (const field of ["origin", "version", "revision"]) {
    if (saved[field] !== fresh[field]) {
      problems.push(`${field} 是 ${JSON.stringify(saved[field])}，这一次是 ${fresh[field]}`);
    }
  }
  for (const row of ROWS) {
    const before = saved.packages?.[row.id];
    const now = fresh.packages[row.id];
    if (!before || !now) continue;
    if (before.name !== now.name || before.sha256 !== now.sha256) {
      problems.push(`${rowLabel(row)} 包和上一次的不是同一个文件`);
    }
  }
  return problems;
}

/** 接着上一次做时的进度：上一次的各行照旧（带着传好、登好的记号），这一次新加的行从头来。 */
export function resumedState(saved, fresh) {
  return { ...saved, packages: { ...fresh.packages, ...saved.packages } };
}

/** 请求失败时给人看的一句话。后端的错误是 { code, message, request_id }；别的原样截一段。 */
export function describeFailure(what, status, body, text) {
  const detail =
    body && typeof body === "object" && (body.code || body.message)
      ? [body.code, body.message, body.request_id && `请求号 ${body.request_id}`]
          .filter(Boolean)
          .join("，")
      : String(text ?? "").slice(0, ERROR_TEXT_LIMIT);
  return `${what}失败（HTTP ${status}）：${detail || "没有返回内容"}`;
}

/** 校验清单（sign-packages-core 的 parseChecksums 的结果）和算出来的对不对得上；返回问题清单。 */
export function checksumProblems(listed, packages) {
  const problems = [];
  for (const { name, sha256 } of Object.values(packages)) {
    const expected = listed.get(name);
    if (!expected) problems.push(`校验清单里没有 ${name}`);
    else if (expected !== sha256) {
      problems.push(`${name} 和校验清单对不上：这不是签名时的那个文件，或者签名之后又被改过`);
    }
  }
  return problems;
}

/** 登记完以后给人看的几行：发布记录的状态，每个包后端自己算校验值的进度。 */
export function summaryLines(release) {
  const lines = [
    `发布记录 ${release.id}：${release.update_line} ${release.version} 修订 ${release.revision}，` +
      `状态 ${release.status}`,
  ];
  for (const artifact of release.artifacts ?? []) {
    const role = artifact.role ?? ROLE.UPDATER;
    lines.push(
      `  ${role}  ${artifact.installer_kind}  ${artifact.filename}  ${artifact.size_bytes} 字节  ` +
        `后端校验：${artifact.verify_status ?? "未知"}`,
    );
  }
  return lines;
}
