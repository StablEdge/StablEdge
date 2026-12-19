/** 纯终端包比「图形包去掉一批目录」多出来的那几样：要加哪些、另给的程序不对时怎么报、日志里怎么说。 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  HOST_PROGRAM,
  PACKAGE_KIND_FILE,
  PKG_KIND,
  TERMINAL_BIN_LINKS,
  TUI_PROGRAM,
} from "./package-constants.mjs";
import {
  ADDED_PROGRAMS,
  DATA_MODE,
  LINK_MODE,
  PROGRAM_MODE,
  TerminalStageError,
  describeAddition,
  terminalAdditions,
} from "./terminal-stage.mjs";

const PROGRAMS = { [HOST_PROGRAM]: "/build/stabledge-host", [TUI_PROGRAM]: "/build/stabledge-tui" };

test("要加的：宿主和客户端两个程序、/usr/bin/stabledge 指向客户端的软链、内容是包类型的标记文件", () => {
  assert.deepEqual(TERMINAL_BIN_LINKS, { "/usr/bin/stabledge": "stabledge-tui" });
  for (const kind of Object.values(PKG_KIND)) {
    assert.deepEqual(terminalAdditions(kind, PROGRAMS), [
      { path: HOST_PROGRAM, type: "file", mode: PROGRAM_MODE, source: PROGRAMS[HOST_PROGRAM] },
      { path: TUI_PROGRAM, type: "file", mode: PROGRAM_MODE, source: PROGRAMS[TUI_PROGRAM] },
      { path: "/usr/bin/stabledge", type: "link", mode: LINK_MODE, link: "stabledge-tui" },
      { path: PACKAGE_KIND_FILE, type: "file", mode: DATA_MODE, content: kind },
    ]);
  }
  assert.deepEqual(Object.values(ADDED_PROGRAMS).sort(), ["host", "tui"]);
});

test("另给的程序缺了、多了、给了空路径，一次报全，不出包", () => {
  const check = (programs, pattern) =>
    assert.throws(
      () => terminalAdditions(PKG_KIND.DEB, programs),
      (err) => err instanceof TerminalStageError && pattern.test(err.message),
    );
  check({ [HOST_PROGRAM]: PROGRAMS[HOST_PROGRAM] }, new RegExp(`缺 ${TUI_PROGRAM}`));
  check({ ...PROGRAMS, [TUI_PROGRAM]: "" }, new RegExp(`缺 ${TUI_PROGRAM}`));
  check({ ...PROGRAMS, "/usr/bin/stabledge-desktop": "/x" }, /多了 \/usr\/bin\/stabledge-desktop/);
  check({}, /缺 .*stabledge-host.*stabledge-tui/);
});

test("日志里的说法：文件带权限和来源，软链带指向", () => {
  const [host, , link, kind] = terminalAdditions(PKG_KIND.RPM, PROGRAMS);
  assert.equal(describeAddition(host), `文件 ${HOST_PROGRAM}（755，取自 /build/stabledge-host）`);
  assert.equal(describeAddition(link), "软链 /usr/bin/stabledge → stabledge-tui");
  assert.equal(describeAddition(kind), `文件 ${PACKAGE_KIND_FILE}（644，内容 "rpm"）`);
});
