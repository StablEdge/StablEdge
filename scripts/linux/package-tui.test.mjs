import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CLI_PROGRAM,
  CLIENT_PROGRAMS,
  DESKTOP_BIN_PROGRAMS,
  HOST_PROGRAM,
  MAIN_PROGRAM,
  MAX_GLIBC_VERSION,
  STATIC_PROGRAMS,
  TERMINAL_BIN_PROGRAMS,
  TUI_PROGRAM,
  glibcChecked,
} from "./package-constants.mjs";
import { DYNAMIC_TAG, buildElf } from "./package-elf-testkit.mjs";
import { programElfFailures } from "./package-io.mjs";
import {
  GUI_LIBRARY_PATTERN,
  MAX_TUI_CLIENT_BYTES,
  guiLibraries,
  hostProblems,
  tuiClientProblems,
} from "./package-tui.mjs";

/** 图形界面的四样库的库名（GTK 3、WebKitGTK 4.1 的写法）。 */
const GUI_LIBRARIES = [
  "libwebkit2gtk-4.1.so.0",
  "libgtk-3.so.0",
  "libgdk-3.so.0",
  "libjavascriptcoregtk-4.1.so.0",
];
/** 样本：带内嵌宿主的程序点名要的库，图形界面的四样之外还有别的。 */
const HOST_LIBRARIES = [...GUI_LIBRARIES, "libgdk_pixbuf-2.0.so.0", "libglib-2.0.so.0"];
/** 样本：只用标准库的程序点名要的库。 */
const PLAIN_LIBRARIES = ["libgcc_s.so.1", "libm.so.6", "libc.so.6"];

function needed(libraries) {
  return [...libraries.map((name) => [DYNAMIC_TAG.NEEDED, name]), [DYNAMIC_TAG.END, ""]];
}

function withElfFile(elf, use) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "package-tui-test-"));
  try {
    const file = path.join(dir, "program");
    fs.writeFileSync(file, elf);
    return use(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("图形界面的库：GTK、GDK、WebKitGTK 和它的 JavaScript 引擎都认；名字只是带这几个字的别的库不认", () => {
  assert.deepEqual(guiLibraries([...PLAIN_LIBRARIES, ...HOST_LIBRARIES]), GUI_LIBRARIES);
  assert.deepEqual(guiLibraries(PLAIN_LIBRARIES), []);
  // 换了大版本的库名也认。
  assert.ok(GUI_LIBRARY_PATTERN.test("libgtk-4.so.1"));
  assert.ok(GUI_LIBRARY_PATTERN.test("libwebkitgtk-6.0.so.4"));
  for (const other of ["libgdk_pixbuf-2.0.so.0", "libdbus-1.so.3", "libssl.so.3", "libnotgtk.so"]) {
    assert.ok(!GUI_LIBRARY_PATTERN.test(other), other);
  }
});

test("纯客户端的规则：没链图形界面的库、不超上限的合格；链了的把库名列出来；正好等于上限放行，多一个字节就报", () => {
  const ok = { bytes: MAX_TUI_CLIENT_BYTES, libraries: PLAIN_LIBRARIES };
  assert.deepEqual(tuiClientProblems(TUI_PROGRAM, ok), []);
  // 纯静态的客户端一个库也不要，同样合格。
  assert.deepEqual(tuiClientProblems(TUI_PROGRAM, { bytes: 1, libraries: [] }), []);
  const linked = tuiClientProblems(TUI_PROGRAM, { ...ok, libraries: HOST_LIBRARIES });
  assert.equal(linked.length, 1);
  assert.match(
    linked[0],
    /^\/usr\/bin\/stabledge-tui 链了图形界面的库（libwebkit2gtk-4\.1\.so\.0、/,
  );
  // 只列图形界面的那几个，别的库不列。
  assert.ok(!linked[0].includes("libglib"));
  const big = tuiClientProblems(TUI_PROGRAM, { ...ok, bytes: MAX_TUI_CLIENT_BYTES + 1 });
  assert.equal(big.length, 1);
  assert.match(big[0], /超过纯客户端的上限/);
  // 主 crate 里那个同名程序两条都中，两条都报。
  const host = { bytes: MAX_TUI_CLIENT_BYTES * 4, libraries: HOST_LIBRARIES };
  assert.equal(tuiClientProblems(TUI_PROGRAM, host).length, 2);
});

test("登记：客户端、宿主只在纯终端包的 /usr/bin 里，命令行小程序只在图形包里；都不要求静态链接，查 glibc 的那一组取得到", () => {
  assert.equal(TUI_PROGRAM, "/usr/bin/stabledge-tui");
  assert.equal(HOST_PROGRAM, "/usr/bin/stabledge-host");
  assert.deepEqual(CLIENT_PROGRAMS, [TUI_PROGRAM, CLI_PROGRAM]);
  for (const program of [TUI_PROGRAM, HOST_PROGRAM]) {
    assert.ok(TERMINAL_BIN_PROGRAMS.includes(program) && !DESKTOP_BIN_PROGRAMS.includes(program));
  }
  assert.ok(
    DESKTOP_BIN_PROGRAMS.includes(CLI_PROGRAM) && !TERMINAL_BIN_PROGRAMS.includes(CLI_PROGRAM),
  );
  for (const program of [TUI_PROGRAM, HOST_PROGRAM, CLI_PROGRAM]) {
    assert.ok(!STATIC_PROGRAMS.includes(program), program);
  }
  for (const binPrograms of [DESKTOP_BIN_PROGRAMS, TERMINAL_BIN_PROGRAMS]) {
    // 返回的是几组「通配 → 程序」（4590d76ac 起另有内置 ffmpeg 一组）；/usr/bin 那组排第一。
    const groups = glibcChecked(binPrograms);
    const [[glob, programs]] = groups;
    assert.equal(programs, binPrograms);
    assert.ok(groups.slice(1).every(([, others]) => !others.some((p) => binPrograms.includes(p))));
    // 取文件用的是「usr/bin/stabledge*」这样的通配：每个程序的名字都得以包名开头才取得出来。
    for (const program of binPrograms) {
      assert.ok(glob.endsWith("*") && program.slice(1).startsWith(glob.slice(0, -1)), program);
    }
  }
});

test("纯终端宿主：链了图形界面的库就报，只列那几样；不查大小", () => {
  assert.deepEqual(hostProblems(HOST_PROGRAM, { libraries: PLAIN_LIBRARIES }), []);
  const linked = hostProblems(HOST_PROGRAM, { libraries: HOST_LIBRARIES });
  assert.equal(linked.length, 1);
  assert.match(
    linked[0],
    /^\/usr\/bin\/stabledge-host 链了图形界面的库（libwebkit2gtk-4\.1\.so\.0、/,
  );
  assert.ok(!linked[0].includes("libglib"));
  withElfFile(buildElf([], needed(HOST_LIBRARIES)), (file) => {
    const failures = programElfFailures(HOST_PROGRAM, file);
    assert.equal(failures.length, 1, failures.join(" | "));
    assert.match(failures[0], /纯终端宿主编进了 gui feature/);
    // 命令行小程序和客户端一样是纯客户端。
    assert.match(
      programElfFailures(CLI_PROGRAM, file)[0],
      /^\/usr\/bin\/stabledge 链了图形界面的库/,
    );
  });
});

test("包检查：包里的终端版客户端链了图形界面的库就报；同样的文件放在主程序的位置不报；glibc 的上限照样查它", () => {
  withElfFile(buildElf([], needed(HOST_LIBRARIES)), (file) => {
    const failures = programElfFailures(TUI_PROGRAM, file);
    assert.equal(failures.length, 1, failures.join(" | "));
    assert.match(failures[0], /链了图形界面的库（.*libgtk-3\.so\.0/);
    assert.deepEqual(programElfFailures(MAIN_PROGRAM, file), []);
  });
  withElfFile(buildElf([], needed(PLAIN_LIBRARIES)), (file) => {
    assert.deepEqual(programElfFailures(TUI_PROGRAM, file), []);
  });
  const newGlibc = [{ library: "libc.so.6", versions: ["GLIBC_2.39"] }];
  withElfFile(buildElf(newGlibc, needed(PLAIN_LIBRARIES)), (file) => {
    const failures = programElfFailures(TUI_PROGRAM, file);
    assert.equal(failures.length, 1, failures.join(" | "));
    assert.match(failures[0], new RegExp(`要求 glibc 2\\.39，高于上限 ${MAX_GLIBC_VERSION}`));
  });
});

test("包检查：客户端取不出来、读不出来都记成不合格，不当成没问题", () => {
  const missing = programElfFailures(
    TUI_PROGRAM,
    path.join(os.tmpdir(), "package-tui-no-such-file"),
  );
  assert.equal(missing.length, 1);
  assert.match(missing[0], /包里取不出 \/usr\/bin\/stabledge-tui/);
  withElfFile(Buffer.from("#!/bin/sh\nexec stabledge --tui\n"), (file) => {
    const failures = programElfFailures(TUI_PROGRAM, file);
    assert.equal(failures.length, 1);
    assert.match(failures[0], /读不出 \/usr\/bin\/stabledge-tui/);
  });
});
