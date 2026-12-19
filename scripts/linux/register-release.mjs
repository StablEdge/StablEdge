#!/usr/bin/env node
/**
 * 把签好名的 deb、rpm 传到更新服务器，登记成一条「草稿」发布记录。到草稿为止：
 * 发布由人在管理端网页上核对之后点，本脚本不调发布接口。
 *
 * 用法：
 *   node scripts/linux/register-release.mjs --dir <签名产物目录> --notes-file <更新说明文件>
 *        [--deb-sig <文件>] [--rpm-sig <文件>] [--with-terminal] [--reupload] [--allow-rehearsal]
 *        [--dry-run]
 *
 *   --dir              sign-packages.mjs 的产物目录（包、SHA256SUMS 和公钥都在里面）
 *   --notes-file       更新说明，纯文本，UTF-8
 *   --deb-sig/--rpm-sig  图形包应用内更新的签名文件，默认是包旁边的「包名.sig」
 *   --with-terminal    纯终端的 deb、rpm 也登记（role=terminal，不带更新签名）。不加就只登图形包：
 *                      后端带 role 的版本上线之前不要加。只登过图形包的草稿，之后加上它再跑一次就是补登
 *   --reupload         上一次传上去的文件不要了，重新传
 *   --allow-rehearsal  演练签名的产物也登记。只给测试环境联调用
 *   --dry-run          只做本机上的检查，列出将要发出的请求，不联网
 *
 * 环境变量：
 *   STABLEDGE_DAB_ADMIN_URL    后端地址，只到主机为止
 *   STABLEDGE_DAB_ADMIN_TOKEN  管理员令牌（会过期；只从环境变量读，不接受命令行参数）
 *   STABLEDGE_UPDATER_PUBKEY   应用内更新的公钥，和出包时给的是同一个
 *
 * 动手之前先在本机查三件事，任何一件不过就不联网：
 *   1. 要登记的包和校验清单对得上（传的就是 GPG 签过名的那几个文件。rpm 的签名在包里，签完文件就变了）；
 *   2. 图形包的更新签名用更新公钥验得过（登记一个验不过的签名，要等发布以后客户端更新失败才会发现）；
 *      纯终端包旁边不能有「包名.sig」（后端不收 terminal 行的签名，有了说明签错了包）；
 *   3. 版本和修订号取自仓库（package.json、src-tauri/linux/package-revision），文件名按它们算，不接受另给。
 * 演练签名的产物不加 --allow-rehearsal 不登记。算演练的有两种：目录里有演练标记文件；目录里随产物放的
 * 那份公钥不是发布公钥（指纹钉在 sign-packages-core.mjs），或者公钥文件不在。后一种是防标记文件被删、拷漏；
 * 这里不验 GPG 签名（这台机器上不一定有 gpg）。
 *
 * 可以重复运行：每做完一步就记进「<产物目录>.register-state.json」，中途断了（最常见的是令牌过期）
 * 换好令牌原样再运行一次，从停下的地方接着做，传完的文件不再传。
 * 不挑系统：只用 Node 自带的功能，在保管更新私钥的那台机器上出完更新签名就可以接着跑。
 *
 * 退出码：0 这一次要登的包都已登记，1 失败，2 参数错误。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { verifyUpdaterSignature } from "../installer-shell-release.mjs";
import { UPDATER_ENV } from "../release-updater.mjs";
import { requiredRelease } from "./apply-revision.mjs";
import { CHECK_EXIT } from "./package-constants.mjs";
import { CheckError } from "./package-io.mjs";
import * as core from "./register-release-core.mjs";
import { ensureArtifact, ensureRelease, getRelease } from "./register-release-steps.mjs";
import {
  CHECKSUMS_NAME,
  PUBLISHED_KEY_NAME,
  REHEARSAL_NOTE_NAME,
  parseChecksums,
  rehearsalReason,
} from "./sign-packages-core.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OPTION = {
  DIR: "dir",
  NOTES_FILE: "notes-file",
  DEB_SIG: "deb-sig",
  RPM_SIG: "rpm-sig",
  WITH_TERMINAL: "with-terminal",
  REUPLOAD: "reupload",
  ALLOW_REHEARSAL: "allow-rehearsal",
  DRY_RUN: "dry-run",
};
const FLAG_OPTIONS = [
  OPTION.WITH_TERMINAL,
  OPTION.REUPLOAD,
  OPTION.ALLOW_REHEARSAL,
  OPTION.DRY_RUN,
];
const REQUIRED_OPTIONS = [OPTION.DIR, OPTION.NOTES_FILE];
const SIG_OPTION = { deb: OPTION.DEB_SIG, rpm: OPTION.RPM_SIG };
const SIG_SUFFIX = ".sig";
const MS_PER_SECOND = 1000;
const JSON_INDENT = 2;

const log = (message) => console.log(`${core.LOG_PREFIX} ${message}`);
const fail = (message) => {
  throw new core.RegisterError(CHECK_EXIT.FAILED, message);
};

function parseCli(argv) {
  let values;
  try {
    const type = (name) => (FLAG_OPTIONS.includes(name) ? "boolean" : "string");
    const options = Object.fromEntries(
      Object.values(OPTION).map((name) => [name, { type: type(name) }]),
    );
    ({ values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options }));
  } catch (err) {
    throw new core.RegisterError(CHECK_EXIT.USAGE, err.message);
  }
  const missing = REQUIRED_OPTIONS.filter((name) => !values[name]);
  if (missing.length > 0) {
    const names = missing.map((name) => `--${name}`).join("、");
    throw new core.RegisterError(CHECK_EXIT.USAGE, `缺参数：${names}`);
  }
  return values;
}

function readText(file, what) {
  try {
    return fs.readFileSync(file, "utf-8");
  } catch (err) {
    return fail(`读不了${what} ${file}：${err.message}`);
  }
}

/**
 * 读进一个包。图形包的更新签名验得过才返回；纯终端包的签名文件必须不在（signature 记 null）。
 */
function loadPackage(row, file, signatureFile, pubkey) {
  const name = path.basename(file);
  if (!fs.existsSync(file)) {
    fail(`没有 ${file}（版本和修订号取自仓库，文件名是按它们算出来的）`);
  }
  const hasSignature = fs.existsSync(signatureFile);
  const wanted = row.role === core.ROLE.UPDATER;
  const signature = hasSignature && wanted ? readText(signatureFile, "更新签名").trim() : null;
  const problems = core.signatureProblems(row, hasSignature && !wanted ? "" : signature);
  // 整个读进内存：校验值和更新签名都要过一遍全文，包只有几百 MB。
  const bytes = fs.readFileSync(file);
  if (problems.length === 0 && signature !== null) {
    const problem = verifyUpdaterSignature(bytes, signature, pubkey);
    if (problem) problems.push(problem);
  }
  if (problems.length > 0) {
    fail(`${name} 的更新签名（${signatureFile}）不能用：${problems.join("；")}`);
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { name, file, sizeBytes: bytes.length, sha256, signature };
}

/** 读进这一次要登的包（键是行的 id），查完更新签名和校验清单才返回。 */
function loadPackages(cli, rows, names, pubkey) {
  const dir = path.resolve(cli[OPTION.DIR]);
  const keyFile = path.join(dir, PUBLISHED_KEY_NAME);
  const keyArmor = fs.existsSync(keyFile) ? readText(keyFile, "公钥") : null;
  const rehearsal = rehearsalReason(fs.existsSync(path.join(dir, REHEARSAL_NOTE_NAME)), keyArmor);
  if (rehearsal !== null) {
    if (!cli[OPTION.ALLOW_REHEARSAL]) {
      fail(`${dir} 是演练签名的产物（${rehearsal}），不能登记`);
    }
    log(`注意：这是演练签名的产物（${rehearsal}），只能登记到测试环境。`);
  }
  const packages = {};
  for (const row of rows) {
    const file = path.join(dir, names[row.id]);
    const given = row.role === core.ROLE.UPDATER ? cli[SIG_OPTION[row.kind]] : undefined;
    const signatureFile = given ?? `${file}${SIG_SUFFIX}`;
    packages[row.id] = loadPackage(row, file, path.resolve(signatureFile), pubkey);
  }
  const listed = parseChecksums(readText(path.join(dir, CHECKSUMS_NAME), "校验清单"));
  const mismatches = core.checksumProblems(listed, packages);
  if (mismatches.length > 0) fail(mismatches.join("；"));
  return packages;
}

/** 盘上有这一次的进度就接着用，没有就从头开始；是别的一次留下的就不做。 */
function loadState(stateFile, fresh) {
  if (!fs.existsSync(stateFile)) return fresh;
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(stateFile, "utf-8"));
  } catch (err) {
    return fail(`进度文件 ${stateFile} 读不出来：${err.message}`);
  }
  const problems = core.stateProblems(saved, fresh);
  if (problems.length > 0) {
    const why = problems.join("；");
    fail(`进度文件 ${stateFile} 不是这一次的（${why}）。确认上一次的事已经了结，把它挪走再运行`);
  }
  log(`接着上一次做（进度文件 ${stateFile}）。`);
  return core.resumedState(saved, fresh);
}

function dryRun(ctx, packages, envProblems) {
  log("只做检查，不联网。要登的包和校验清单、更新签名都对得上。将要发出的请求：");
  for (const { what, body } of core.plannedRequests({ ...ctx, packages })) {
    console.log(`  ${what}\n    ${JSON.stringify(body)}`);
  }
  for (const problem of envProblems) log(`注意，正式运行前要先解决：${problem}`);
}

async function register(ctx, packages, cli) {
  const stateFile = core.statePath(cli[OPTION.DIR]);
  const fresh = core.newState({ ...ctx, packages });
  ctx.state = loadState(stateFile, fresh);
  ctx.save = () => fs.writeFileSync(stateFile, `${JSON.stringify(ctx.state, null, JSON_INDENT)}\n`);
  log(`后端 ${ctx.state.origin}`);
  const release = await ensureRelease(ctx);
  for (const row of ctx.rows) {
    await ensureArtifact(ctx, release, row, packages[row.id], cli[OPTION.REUPLOAD] === true);
  }
  console.log("");
  for (const line of core.summaryLines(await getRelease(ctx))) log(line);
  log(
    `${ctx.rows.length} 个包都已登记，记录还是草稿。接下来：在管理端网页上核对，等后端校验完，由人点发布。`,
  );
  if (ctx.rows === core.MAIN_ROWS) {
    log(`纯终端包这次没登（没加 --${OPTION.WITH_TERMINAL}）：只归档、放官网下载页。`);
  }
  log(`进度文件 ${stateFile} 发布之后就用不着了。`);
}

async function main() {
  const cli = parseCli(process.argv.slice(2));
  const env = process.env;
  // 后端也只收三段数字的版本号；在读包、连后端之前先拦，和出包、包检查是同一条规则。
  const { version, revision } = requiredRelease(REPO_ROOT);
  const pubkey = env[UPDATER_ENV.PUBKEY];
  if (!pubkey) {
    fail(`没有设置环境变量 ${UPDATER_ENV.PUBKEY}（应用内更新的公钥）：没法确认更新签名验得过`);
  }
  const notes = readText(path.resolve(cli[OPTION.NOTES_FILE]), "更新说明");
  const notesIssues = core.notesProblems(notes);
  if (notesIssues.length > 0) fail(notesIssues.join("；"));

  const rows = core.selectedRows(cli[OPTION.WITH_TERMINAL] === true);
  const which = rows.map(core.rowLabel).join("、");
  log(`版本 ${version}，修订 ${revision}。读 ${which}，核对更新签名和校验清单 …`);
  const packages = loadPackages(cli, rows, core.packageNames(version, revision), pubkey);
  const token = env[core.DAB_ENV.TOKEN];
  const envProblems = [
    ...core.baseUrlProblems(env),
    ...core.tokenProblems(token, Date.now() / MS_PER_SECOND),
  ];
  const baseUrl = env[core.DAB_ENV.BASE_URL];
  const ctx = { env, token, version, revision, notes, baseUrl, rows, log };
  if (cli[OPTION.DRY_RUN]) {
    dryRun(ctx, packages, envProblems);
    return;
  }
  if (envProblems.length > 0) fail(envProblems.join("；"));
  await register(ctx, packages, cli);
}

main().catch((err) => {
  if (!(err instanceof core.RegisterError) && !(err instanceof CheckError)) throw err;
  console.error(`${core.LOG_PREFIX} 失败：${err.message}`);
  process.exitCode = err.code;
});
