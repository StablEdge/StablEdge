import assert from "node:assert/strict";
import test from "node:test";

import {
  capsMirrorFailures,
  strippedCommandsMirrorFailures,
  tuiMirrorFailures,
} from "./check-me-flavor-mirror.mjs";

const RUST = `
pub mod caps {
    const IS_ME: bool = cfg!(feature = "me");
    pub const ACCOUNT_LOGIN: bool = !IS_ME;
    pub const MOBILE_RELAY: bool = true;
}
`;

const ts = (body) => `export const BUILD_CAPS = Object.freeze({\n${body}\n});\n`;

test("能力位两端一致时无失败", () => {
  const source = ts("  ACCOUNT_LOGIN: !IS_ME_BUILD,\n  MOBILE_RELAY: true,");
  assert.deepEqual(capsMirrorFailures(RUST, source), []);
});

test("缺位、多位、取值不一致都报出来", () => {
  const source = ts("  ACCOUNT_LOGIN: IS_ME_BUILD,\n  EXTRA: true,");
  const failures = capsMirrorFailures(RUST, source);
  assert.equal(failures.length, 3);
  assert.ok(failures.some((f) => f.includes("ACCOUNT_LOGIN")));
  assert.ok(failures.some((f) => f.includes("缺少能力位 MOBILE_RELAY")));
  assert.ok(failures.some((f) => f.includes("多出") && f.includes("EXTRA")));
});

test("终端客户端形态名按档核对", () => {
  const tui = [
    '#[cfg(not(feature = "me"))]\nmod values {\n    pub const DATA_DIR_NAME: &str = "StablEdge";\n}',
    '#[cfg(feature = "me")]\nmod values {\n    pub const DATA_DIR_NAME: &str = "StablEdge";\n}',
  ].join("\n");
  const failures = tuiMirrorFailures(tui, {
    team: { DATA_DIR_NAME: "StablEdge" },
    me: { DATA_DIR_NAME: "StablEdge Me" },
  });
  assert.equal(failures.length, 1);
  assert.match(failures[0], /（me）DATA_DIR_NAME/);
});

const REGISTRY = [
  "        $next!([$($acc)*",
  "            crate::commands::kept::kept_cmd,",
  '            #[cfg(not(feature = "me"))]',
  "            crate::sync::commands::sync_status,",
  '            #[cfg(not(feature = "me"))]',
  "            crate::commands::share::share_create,",
].join("\r\n");

const strippedTs = (names) =>
  `export const ME_STRIPPED_COMMANDS: ReadonlySet<string> = new Set([\n${names
    .map((n) => `  "${n}",`)
    .join("\n")}\n]);\n`;

test("Me 剥掉的命令两端一致时无失败（CRLF 也认）", () => {
  assert.deepEqual(
    strippedCommandsMirrorFailures([REGISTRY], strippedTs(["sync_status", "share_create"])),
    [],
  );
});

test("Me 剥掉的命令前端缺一条、多一条都报出来", () => {
  const failures = strippedCommandsMirrorFailures(
    [REGISTRY],
    strippedTs(["sync_status", "kept_cmd"]),
  );
  assert.equal(failures.length, 2);
  assert.ok(failures.some((f) => f.includes("缺少") && f.includes("share_create")));
  assert.ok(failures.some((f) => f.includes("kept_cmd")));
});
