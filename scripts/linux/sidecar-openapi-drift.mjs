#!/usr/bin/env node
/**
 * 出包时比两套依赖下辅助程序导出的 OpenAPI（为什么、怎样算失败，见 sidecar-openapi-core.mjs）。
 *
 *   node scripts/linux/sidecar-openapi-drift.mjs --reference-python <官方版依赖的 python> --product-python <这个形态的 python>
 *
 * 两个 python 各在 python/ 下跑一遍 `-m app.codegen.dump_openapi`（和 scripts/codegen-sidecar.mjs 同一个入口），
 * 导出的两份逐项比，按这个产品形态（STABLEDGE_LINUX_PRODUCT）的 openapiAllowedDrift 放行。每处差异打一行。
 * 路径给绝对的：子进程的工作目录在 python/ 下。
 *
 * 退出码：0 只有放行的差异（或没有差异）；1 有放行清单以外的差异、清单里有没出现的一处，或导不出来；2 参数错误。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { NO_BYTECODE_ENV } from "./build-packages-core.mjs";
import { CURRENT_PRODUCT } from "./linux-product.mjs";
import { CHECK_EXIT } from "./package-constants.mjs";
import { PROBE_TIMEOUT_MS, PYTHON_ISOLATION_ENV } from "./runtimes-constants.mjs";
import { DRIFT_OPTION, driftLine, judgeDrift, openapiDrift } from "./sidecar-openapi-core.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOG_PREFIX = "[sidecar-openapi-drift]";
const USAGE = `用法：node scripts/linux/sidecar-openapi-drift.mjs --${DRIFT_OPTION.REFERENCE} <python> --${DRIFT_OPTION.PRODUCT} <python>`;
const DUMP_MODULE = "app.codegen.dump_openapi";

class DriftError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const log = (message) => console.log(`${LOG_PREFIX} ${message}`);

function parseCli(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        [DRIFT_OPTION.REFERENCE]: { type: "string" },
        [DRIFT_OPTION.PRODUCT]: { type: "string" },
      },
      strict: true,
    }));
  } catch (err) {
    throw new DriftError(CHECK_EXIT.USAGE, err.message);
  }
  const reference = values[DRIFT_OPTION.REFERENCE];
  const product = values[DRIFT_OPTION.PRODUCT];
  if (!reference || !product) throw new DriftError(CHECK_EXIT.USAGE, "两个 python 都要给");
  return { reference: path.resolve(reference), product: path.resolve(product) };
}

function dump(python, out) {
  const result = spawnSync(python, ["-m", DUMP_MODULE, "--out", out], {
    cwd: path.join(REPO_ROOT, "python"),
    env: { ...process.env, ...NO_BYTECODE_ENV, ...PYTHON_ISOLATION_ENV },
    stdio: ["ignore", "inherit", "inherit"],
    timeout: PROBE_TIMEOUT_MS,
  });
  if (result.error || result.status !== 0 || !fs.existsSync(out)) {
    const why = result.error ? result.error.message : `退出码 ${result.status}`;
    throw new DriftError(CHECK_EXIT.FAILED, `${python} 导不出 OpenAPI（${why}）`);
  }
  return JSON.parse(fs.readFileSync(out, "utf8"));
}

function main(argv) {
  const cli = parseCli(argv);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidecar-openapi-"));
  try {
    const reference = dump(cli.reference, path.join(dir, "reference.json"));
    const product = dump(cli.product, path.join(dir, "product.json"));
    const verdict = judgeDrift(
      openapiDrift(reference, product),
      CURRENT_PRODUCT.openapiAllowedDrift,
    );
    log(
      `${CURRENT_PRODUCT.product}：放行 ${verdict.allowed.length} 处，清单外 ${verdict.unexpected.length} 处，清单里没出现 ${verdict.stale.length} 处`,
    );
    for (const item of verdict.allowed) log(`放行 ${driftLine(item)}`);
    for (const item of verdict.unexpected) log(`清单外 ${driftLine(item)}`);
    for (const item of verdict.stale)
      log(`没出现（该从 openapiAllowedDrift 删掉）${driftLine(item)}`);
    if (verdict.failed) {
      throw new DriftError(CHECK_EXIT.FAILED, "OpenAPI 和官方版依赖下导出的有放行清单以外的出入");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof DriftError)) throw err;
    console.error(`${LOG_PREFIX} 失败：${err.message}`);
    if (err.code === CHECK_EXIT.USAGE) console.error(USAGE);
    process.exitCode = err.code;
  }
}
