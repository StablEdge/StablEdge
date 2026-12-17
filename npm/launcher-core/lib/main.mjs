/**
 * Launcher flow: parse flags -> read the package config and load its download source ->
 * check platform -> make sure the runtime of this package's version is in the cache
 * (download and verify on first run only) -> one-time notice about the desktop app's command of
 * the same name (gui-notice.mjs) -> run it.
 * Returns the process exit code; never calls process.exit itself.
 */
import os from "node:os";

import { COMMAND_HELP, COMMAND_REPAIR, COMMAND_WHERE, helpText, parseCli } from "./cli.mjs";
import {
  EXIT_OK,
  EXIT_FAILURE,
  EXIT_UNSUPPORTED_PLATFORM,
  LauncherError,
  errorDetail,
} from "./errors.mjs";
import { noticeGuiCommandOnce } from "./gui-notice.mjs";
import { ensureInstalled } from "./install.mjs";
import { createTranslator, pickLanguage, runtimeLocale } from "./messages.mjs";
import {
  brandParams,
  loadSource,
  ownVersion,
  parseLauncherConfig,
  PLACEHOLDER_VERSION,
  readManifest,
} from "./package-info.mjs";
import { cacheRoot, VERSION_PATTERN } from "./paths.mjs";
import { resolveTarget } from "./platform.mjs";
import { runRuntime } from "./run.mjs";

const CARRIAGE_RETURN = "\r";
const NEWLINE = "\n";
const CLEAR_LINE = "\u001b[2K";

/** Messages go to stderr so `--npm-where` output on stdout stays machine-readable. */
function createOutput(t, stderr) {
  let progressShown = false;
  const endProgress = () => {
    if (progressShown) stderr.write(NEWLINE);
    progressShown = false;
  };
  return {
    say(key, params) {
      endProgress();
      stderr.write(`${t(key, params)}${NEWLINE}`);
    },
    warn(key, params) {
      endProgress();
      stderr.write(`${t(key, params)}${NEWLINE}`);
    },
    progress(percent) {
      if (!stderr.isTTY) return;
      stderr.write(`${CARRIAGE_RETURN}${CLEAR_LINE}${t("progress", { percent })}`);
      progressShown = true;
    },
    endProgress,
  };
}

function checkVersion(version) {
  if (version === PLACEHOLDER_VERSION || !VERSION_PATTERN.test(version)) {
    throw new LauncherError("placeholderVersion", { version: version || "?" });
  }
}

/**
 * @param {{ argv: string[], env?: object, platform?: string, arch?: string,
 *           osRelease?: string, homedir?: string, stdout?: object, stderr?: object,
 *           manifest?: object, importSource?: Function }} input `manifest` / `importSource`
 *   replace the package's own package.json and the source loader (tests)
 * @returns {Promise<number>}
 */
export async function main(input) {
  const {
    argv,
    env = process.env,
    platform = process.platform,
    arch = process.arch,
    osRelease = os.release(),
    homedir = os.homedir(),
    stdout = process.stdout,
    stderr = process.stderr,
  } = input;
  const language = pickLanguage({ env, platform, intlLocale: runtimeLocale() });
  let t = createTranslator(language);
  let out = createOutput(t, stderr);
  try {
    const cli = parseCli(argv);
    const manifest = input.manifest ?? readManifest();
    const config = parseLauncherConfig(manifest);
    t = createTranslator(language, { brand: brandParams(config) });
    out = createOutput(t, stderr);
    const source = await loadSource(config, input.importSource);
    t = createTranslator(language, { brand: brandParams(config), extra: source.MESSAGES });
    out = createOutput(t, stderr);
    if (cli.command === COMMAND_HELP) {
      stdout.write(`${helpText(t, config.command)}${NEWLINE}`);
      return EXIT_OK;
    }
    const resolved = resolveTarget(platform, arch);
    if (!resolved.supported) {
      throw new LauncherError(resolved.reasonKey, { platform, arch }, EXIT_UNSUPPORTED_PLATFORM);
    }
    const root = cacheRoot({ platform, env, homedir, cacheDir: config.cacheDir });
    if (cli.command === COMMAND_WHERE) {
      stdout.write(`${root}${NEWLINE}`);
      return EXIT_OK;
    }
    const version = ownVersion(manifest);
    checkVersion(version);
    const force = cli.command === COMMAND_REPAIR;
    if (force) out.say("repairing", { version });
    const ctx = {
      version,
      target: resolved.target,
      root,
      env,
      platform,
      osRelease,
      config,
      source,
      force,
      ...out,
    };
    const exe = await ensureInstalled(ctx);
    if (force) return EXIT_OK;
    noticeGuiCommandOnce({ config, platform, env, root, say: out.say });
    return await runRuntime(exe, cli.passthrough, { env, platform });
  } catch (error) {
    out.endProgress();
    if (error instanceof LauncherError) {
      stderr.write(`${t(error.key, error.params)}${NEWLINE}`);
      return error.exitCode;
    }
    stderr.write(`${t("unexpected", { detail: errorDetail(error) })}${NEWLINE}`);
    return EXIT_FAILURE;
  }
}
