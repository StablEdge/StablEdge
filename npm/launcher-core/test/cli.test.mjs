import assert from "node:assert/strict";
import { test } from "node:test";

import {
  COMMAND_HELP,
  COMMAND_REPAIR,
  COMMAND_RUN,
  COMMAND_WHERE,
  FLAG_REPAIR,
  FLAG_WHERE,
  helpText,
  parseCli,
} from "../lib/cli.mjs";
import { createTranslator, LANG_EN } from "../lib/messages.mjs";
import { childEnv, exitCodeOf, INSTALL_SOURCE_ENV, INSTALL_SOURCE_NPM } from "../lib/run.mjs";

test("flag names", () => {
  assert.equal(FLAG_REPAIR, "--npm-repair");
  assert.equal(FLAG_WHERE, "--npm-where");
});

test("plain arguments are passed through unchanged", () => {
  assert.deepEqual(parseCli(["--self-check", "a b", "-x"]), {
    command: COMMAND_RUN,
    passthrough: ["--self-check", "a b", "-x"],
  });
  assert.deepEqual(parseCli([]), { command: COMMAND_RUN, passthrough: [] });
});

test("launcher flags are consumed and never passed on", () => {
  assert.deepEqual(parseCli(["--npm-repair"]), { command: COMMAND_REPAIR, passthrough: [] });
  assert.deepEqual(parseCli(["x", "--npm-where"]), { command: COMMAND_WHERE, passthrough: ["x"] });
  assert.equal(parseCli(["--npm-repair", "--npm-help"]).command, COMMAND_HELP);
  assert.equal(parseCli(["--npm-repair", "--npm-where"]).command, COMMAND_WHERE);
});

test("after -- nothing is interpreted", () => {
  assert.deepEqual(parseCli(["--", "--npm-repair"]), {
    command: COMMAND_RUN,
    passthrough: ["--", "--npm-repair"],
  });
});

test("help lists the launcher commands under the package's own command name", () => {
  const team = helpText(
    createTranslator(LANG_EN, { brand: { command: "stabledge" } }),
    "stabledge",
  );
  assert.match(team, /stabledge --npm-repair/);
  assert.match(team, /stabledge --npm-where/);
  assert.match(team, /Commands of the stabledge npm launcher/);
  const me = helpText(createTranslator(LANG_EN, { brand: { command: "seme" } }), "seme");
  assert.match(me, /seme --npm-repair/);
  assert.match(me, /seme --npm-help/);
  assert.equal(/stabledge/.test(me), false);
});

test("runtime environment marks the npm install source", () => {
  assert.equal(INSTALL_SOURCE_ENV, "STABLEDGE_INSTALL_SOURCE");
  assert.equal(INSTALL_SOURCE_NPM, "npm");
  const env = childEnv({ PATH: "p" });
  assert.deepEqual(env, { PATH: "p", STABLEDGE_INSTALL_SOURCE: "npm" });
});

test("exit codes are passed through", () => {
  assert.equal(exitCodeOf(0, null), 0);
  assert.equal(exitCodeOf(7, null), 7);
  assert.equal(exitCodeOf(3221225786, null), 3221225786);
  assert.equal(exitCodeOf(null, "SIGTERM"), 128 + 15);
  assert.equal(exitCodeOf(null, null), 1);
});
