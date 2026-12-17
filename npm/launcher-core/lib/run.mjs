/**
 * Run the cached runtime in the current terminal. Arguments are passed through unchanged,
 * STABLEDGE_INSTALL_SOURCE=npm is added to its environment, and its exit code becomes ours.
 *
 * Ctrl+C reaches the runtime directly (same console / process group), so the launcher
 * ignores SIGINT and waits for the runtime to exit instead of quitting first.
 */
import { spawn } from "node:child_process";
import os from "node:os";

import { LauncherError, EXIT_FAILURE, errorDetail } from "./errors.mjs";

/** The runtime reads this to know it was installed through npm (in-app updates are off). */
export const INSTALL_SOURCE_ENV = "STABLEDGE_INSTALL_SOURCE";
export const INSTALL_SOURCE_NPM = "npm";

const SIGINT = "SIGINT";
/** Forwarded to the runtime on POSIX (on Windows they never reach a console child anyway). */
const FORWARDED_SIGNALS = Object.freeze(["SIGTERM", "SIGHUP"]);
const WIN32 = "win32";
const SIGNAL_EXIT_BASE = 128;

/** Environment for the runtime. Pure. */
export function childEnv(env) {
  return { ...env, [INSTALL_SOURCE_ENV]: INSTALL_SOURCE_NPM };
}

/** Exit code to report for a child that ended with `code` or `signal`. Pure. */
export function exitCodeOf(code, signal) {
  if (typeof code === "number") return code;
  const number = signal ? os.constants.signals[signal] : undefined;
  return number ? SIGNAL_EXIT_BASE + number : EXIT_FAILURE;
}

/**
 * Start `exe` and resolve with its exit code.
 * @param {string} exe
 * @param {string[]} args
 * @param {{ env: object, platform: string, spawnImpl?: typeof spawn }} options
 */
export function runRuntime(exe, args, { env, platform, spawnImpl = spawn }) {
  return new Promise((resolve, reject) => {
    // The only child that is not hidden: it must inherit the user's terminal.
    const child = spawnImpl(exe, args, {
      stdio: "inherit",
      env: childEnv(env),
      windowsHide: false,
    });
    const ignoreInterrupt = () => {};
    const forwarders = new Map();
    process.on(SIGINT, ignoreInterrupt);
    if (platform !== WIN32) {
      for (const signal of FORWARDED_SIGNALS) {
        const forward = () => child.kill(signal);
        forwarders.set(signal, forward);
        process.on(signal, forward);
      }
    }
    const cleanup = () => {
      process.off(SIGINT, ignoreInterrupt);
      for (const [signal, forward] of forwarders) process.off(signal, forward);
    };
    child.once("error", (error) => {
      cleanup();
      reject(new LauncherError("launchFailed", { file: exe, detail: errorDetail(error) }));
    });
    child.once("exit", (code, signal) => {
      cleanup();
      resolve(exitCodeOf(code, signal));
    });
  });
}
