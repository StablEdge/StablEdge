/**
 * register-release 里要联网的几步：找到或建好草稿、传一个包、登记一个包。
 * ctx：baseUrl、token、env、version、revision（字符串）、notes、state（进度）、save（把进度写盘）、
 * log（给人看的一行）。
 * 每做成一步就调一次 ctx.save()，所以任何一步失败都可以原样重跑。
 */
import { CHECK_EXIT } from "./package-constants.mjs";
import * as core from "./register-release-core.mjs";
import { callApi, isSuccess, uploadFile } from "./register-release-http.mjs";

const STATUS_DRAFT = "draft";
const CODE_RELEASE_EXISTS = "release_exists";
const HTTP_CONFLICT = 409;
const HTTP_NOT_FOUND = 404;
const LIST_PAGE_SIZE = 100;
const PROGRESS_STEP_PERCENT = 10;
const PERCENT = 100;
const MS_PER_SECOND = 1000;
const RESUME_HINT = "换一个新令牌，原样再运行一次，会从停下的地方接着做";

const fail = (message) => {
  throw new core.RegisterError(CHECK_EXIT.FAILED, message);
};
const failed = (what, { status, json, text }) =>
  fail(core.describeFailure(what, status, json, text));

/** 调一次管理接口。每次都先看令牌还够不够用：传一个包要几分钟，令牌可能就在这中间过期。 */
async function api(ctx, what, method, url, body) {
  const problems = core.tokenProblems(ctx.token, Date.now() / MS_PER_SECOND);
  if (problems.length > 0) fail(`${what}之前：${problems.join("；")}。${RESUME_HINT}。`);
  try {
    return await callApi({ method, url, token: ctx.token, body });
  } catch (err) {
    return fail(`${what}失败：${err.cause?.message ?? err.message}`);
  }
}

async function apiOk(ctx, what, method, url, body) {
  const response = await api(ctx, what, method, url, body);
  if (!isSuccess(response.status) || !response.json) failed(what, response);
  return response.json;
}

/** 这个版本和修订号已经有记录时，找出那条草稿；不是草稿（已发布或已撤回）就找不到。 */
async function findDraft(ctx) {
  for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
    const query = new URLSearchParams({
      update_line: core.UPDATE_LINE,
      status: STATUS_DRAFT,
      limit: String(LIST_PAGE_SIZE),
      offset: String(offset),
    });
    const url = `${core.endpoint(ctx.baseUrl)}?${query}`;
    const page = await apiOk(ctx, "查已有的发布记录", "GET", url);
    const found = (page.items ?? []).find(
      (item) => item.version === ctx.version && String(item.revision) === ctx.revision,
    );
    if (found) return found;
    if (offset + LIST_PAGE_SIZE >= (page.total ?? 0)) return null;
  }
}

/** 读进度里记的那条发布记录（带着它已登记的包）。它必须还在、还是草稿。 */
export async function getRelease(ctx) {
  const id = ctx.state.releaseId;
  const what = "读发布记录";
  const response = await api(ctx, what, "GET", core.endpoint(ctx.baseUrl, id));
  if (response.status === HTTP_NOT_FOUND) {
    fail(`进度文件里记的发布记录 ${id} 后端已经没有了：把进度文件挪走再运行`);
  }
  if (!isSuccess(response.status) || !response.json) failed(what, response);
  if (response.json.status !== STATUS_DRAFT) {
    fail(`发布记录 ${id} 的状态是 ${response.json.status}，不是草稿，不能再往上登记`);
  }
  return response.json;
}

/** 找到或建好这个版本和修订号的草稿，返回它现在的样子。 */
export async function ensureRelease(ctx) {
  if (ctx.state.releaseId) return getRelease(ctx);
  const label = `${ctx.version} 修订 ${ctx.revision}`;
  const what = "建发布记录";
  const response = await api(ctx, what, "POST", core.endpoint(ctx.baseUrl), core.releaseBody(ctx));
  if (isSuccess(response.status) && response.json?.id) {
    ctx.state.releaseId = response.json.id;
    ctx.log(`已建草稿 ${ctx.state.releaseId}（${label}）。`);
  } else if (response.status === HTTP_CONFLICT && response.json?.code === CODE_RELEASE_EXISTS) {
    const draft = await findDraft(ctx);
    if (!draft) {
      fail(`${label} 已经有一条不是草稿的发布记录（已发布或已撤回）。要重新发，先加修订号`);
    }
    ctx.state.releaseId = draft.id;
    // 更新说明不覆盖：这条草稿可能是有人在管理端建好、改过说明的。
    ctx.log(`${label} 已经有一条草稿 ${draft.id}，接着用它（它的更新说明不动）。`);
  } else {
    failed(what, response);
  }
  ctx.save();
  return getRelease(ctx);
}

/** 每多传完一成报一次。 */
function progressReporter(sizeBytes, log) {
  let reported = 0;
  return (sent) => {
    const percent = Math.floor((sent / sizeBytes) * PERCENT);
    if (percent < reported + PROGRESS_STEP_PERCENT) return;
    reported = percent - (percent % PROGRESS_STEP_PERCENT);
    log(`  ${reported}%`);
  };
}

async function upload(ctx, row, pkg) {
  const label = core.rowLabel(row);
  const url = core.endpoint(ctx.baseUrl, ctx.state.releaseId, "artifacts", "upload-url");
  const body = core.uploadUrlBody(row, pkg);
  const ticket = await apiOk(ctx, `要 ${label} 的上传地址`, "POST", url, body);
  const problems = core.uploadTicketProblems(ticket, ctx.env);
  if (problems.length > 0) fail(`后端给的 ${label} 上传凭据不能用：${problems.join("；")}`);
  ctx.log(`上传 ${pkg.name}（${pkg.sizeBytes} 字节）到 ${core.redactUrl(ticket.upload_url)} …`);
  const what = `上传 ${pkg.name}`;
  let result;
  try {
    result = await uploadFile({
      method: ticket.method,
      url: ticket.upload_url,
      file: pkg.file,
      sizeBytes: pkg.sizeBytes,
      headers: ticket.required_headers ?? {},
      onProgress: progressReporter(pkg.sizeBytes, ctx.log),
    });
  } catch (err) {
    fail(`${what}失败：${err.message}。原样再运行一次会重新传`);
  }
  if (!isSuccess(result.status)) failed(what, { status: result.status, text: result.text });
  return ticket.object_key;
}

/**
 * 让发布记录上有这个包：已经登记过同一个文件就什么都不做；传过没登记就只登记；否则先传再登记。
 * release 是 ensureRelease 的结果，row 是 core.ROWS 里的一行。
 */
export async function ensureArtifact(ctx, release, row, pkg, reupload) {
  const label = core.rowLabel(row);
  const entry = ctx.state.packages[row.id];
  const existing = (release.artifacts ?? []).find((artifact) => core.isRowArtifact(artifact, row));
  if (existing) {
    const sameSignature = (existing.signature ?? null) === (pkg.signature ?? null);
    if (existing.sha256 !== pkg.sha256 || !sameSignature) {
      fail(
        `发布记录上已经登记了一个 ${label} 包（${existing.filename}），` +
          "和这一次的不是同一个文件或同一个签名。在管理端把它删掉再运行",
      );
    }
    entry.artifactId = existing.id;
    ctx.save();
    ctx.log(`${pkg.name} 已经登记过（${existing.id}）。`);
    return;
  }
  if (reupload || !entry.objectKey) {
    entry.objectKey = await upload(ctx, row, pkg);
    // 传完立刻记下：后面登记那一步如果因为令牌过期停下，回来不用再传几百 MB。
    ctx.save();
  } else {
    ctx.log(`${pkg.name} 上一次已经传完，不再传。`);
  }
  const url = core.endpoint(ctx.baseUrl, ctx.state.releaseId, "artifacts");
  const body = core.artifactBody(row, pkg, entry.objectKey);
  const artifact = await apiOk(ctx, `登记 ${pkg.name}`, "POST", url, body);
  entry.artifactId = artifact.id;
  ctx.save();
  ctx.log(`已登记 ${pkg.name}（${artifact.id}）。`);
}
