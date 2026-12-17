#!/usr/bin/env node
/**
 * Entry of every command a launcher package installs (`package.json` `bin`, e.g. `stabledge` /
 * `stabledge-tui` of `npm i -g stabledge`, `seme` of `npm i -g stabledge-me`). The package only
 * holds this small launcher; the terminal runtime is downloaded on first run (see
 * lib/main.mjs). scripts/npm-pack.mjs puts this file and lib/ next to the package's own
 * package.json. Modules are loaded dynamically so an old Node.js still gets a readable message
 * instead of a syntax error.
 */

const MIN_NODE_MAJOR = 18;
const REQUIRED_NODE = `${MIN_NODE_MAJOR}`;
const ARGV_OFFSET = 2;
const EXIT_FAILURE = 1;

function nodeMajor() {
  return Number.parseInt(process.versions.node.split(".")[0], 10);
}

async function start() {
  const messages = await import("../lib/messages.mjs");
  if (!(nodeMajor() >= MIN_NODE_MAJOR)) {
    const language = messages.pickLanguage({
      env: process.env,
      platform: process.platform,
      intlLocale: messages.runtimeLocale(),
    });
    const t = messages.createTranslator(language);
    process.stderr.write(
      `${t("nodeTooOld", { required: REQUIRED_NODE, current: process.versions.node })}\n`,
    );
    return EXIT_FAILURE;
  }
  const { main } = await import("../lib/main.mjs");
  return main({ argv: process.argv.slice(ARGV_OFFSET) });
}

start().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`${error && error.stack ? error.stack : String(error)}\n`);
    process.exitCode = EXIT_FAILURE;
  },
);
