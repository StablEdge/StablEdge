/**
 * The launcher's own flags. They are consumed here and never passed to the runtime; every
 * other argument is forwarded unchanged. Flags after a bare `--` are not interpreted.
 */

export const FLAG_REPAIR = "--npm-repair";
export const FLAG_WHERE = "--npm-where";
export const FLAG_HELP = "--npm-help";
const END_OF_FLAGS = "--";

export const COMMAND_RUN = "run";
export const COMMAND_REPAIR = "repair";
export const COMMAND_WHERE = "where";
export const COMMAND_HELP = "help";

const COMMANDS = Object.freeze({
  [FLAG_REPAIR]: COMMAND_REPAIR,
  [FLAG_WHERE]: COMMAND_WHERE,
  [FLAG_HELP]: COMMAND_HELP,
});

/** Help lines: flag and the message key of its description (text lives in messages.mjs). */
export const HELP_ENTRIES = Object.freeze([
  Object.freeze({ flag: FLAG_REPAIR, key: "helpRepair" }),
  Object.freeze({ flag: FLAG_WHERE, key: "helpWhere" }),
  Object.freeze({ flag: FLAG_HELP, key: "helpHelp" }),
]);
const HELP_INDENT = "  ";
const HELP_GAP = 2;

/**
 * Split argv into the launcher command and the arguments for the runtime.
 * When several launcher flags are given, help wins, then where, then repair.
 * @param {string[]} argv arguments after the script name
 * @returns {{ command: string, passthrough: string[] }}
 */
export function parseCli(argv) {
  const seen = new Set();
  const passthrough = [];
  let flagsEnded = false;
  for (const arg of argv) {
    if (!flagsEnded && arg === END_OF_FLAGS) flagsEnded = true;
    if (!flagsEnded && COMMANDS[arg]) {
      seen.add(COMMANDS[arg]);
      continue;
    }
    passthrough.push(arg);
  }
  const command = [COMMAND_HELP, COMMAND_WHERE, COMMAND_REPAIR].find((c) => seen.has(c));
  return { command: command ?? COMMAND_RUN, passthrough };
}

/**
 * Help text in the user's language.
 * @param {(key: string, params?: object) => string} t
 * @param {string} command the npm command of this package (package-info.mjs)
 */
export function helpText(t, command) {
  const width = Math.max(...HELP_ENTRIES.map((entry) => entry.flag.length)) + HELP_GAP;
  const lines = HELP_ENTRIES.map(
    ({ flag, key }) => `${HELP_INDENT}${command} ${flag.padEnd(width)}${t(key)}`,
  );
  return [t("helpTitle"), ...lines].join("\n");
}
