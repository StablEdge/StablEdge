import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";

import { debOf, tarDir, tarEntry } from "./archive-testkit.mjs";
import {
  CLI_PROGRAM,
  DESKTOP_ENTRY_FILE,
  HOST_PROGRAM,
  MAIN_PROGRAM,
  PACKAGE_KIND_FILE,
  PKG_KIND,
  SEPLUGIN_MIME_FILE,
  TOOL,
  TUI_PROGRAM,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
} from "./package-constants.mjs";
import { parseDebFields, parseTarListing } from "./package-core.mjs";
import {
  TERMINAL_DEPENDS,
  TERMINAL_EXCLUDED_PLUGIN_DIRS,
  TERMINAL_PKG_NAME,
  TERMINAL_PKG_SUMMARY,
  TERMINAL_RECOMMENDS,
} from "./package-flavor.mjs";
import {
  MD5SUMS_FILE,
  debFileName,
  describeListed,
  dpkgDebLevel,
  gzipLevelLike,
  terminalControl,
  terminalMd5sums,
} from "./terminal-deb-core.mjs";
import { buildTerminalDeb } from "./terminal-deb.mjs";

const HAS_DPKG_DEB = spawnSync(TOOL.DPKG_DEB, ["--version"]).status === 0;
const NEEDS_DPKG_DEB = { skip: HAS_DPKG_DEB ? false : "这台机器没有 dpkg-deb" };

const CONTROL_HEAD = [
  "Package: stabledge",
  "Version: 0.4.6-1",
  "Architecture: amd64",
  "Installed-Size: 5000",
  "Homepage: https://stabledge.com",
];
const DESCRIPTION = [
  "Description: StablEdge desktop AI agent",
  " Line one.",
  " .",
  " Line two.",
  "",
];
const DEPENDS = "Depends: git, bubblewrap (>= 0.4), libgtk-3-0, libwebkit2gtk-4.1-0";
const FONTS = "fonts-lohit-beng-bengali | fonts-noto-core";
const CONTROL = [...CONTROL_HEAD, DEPENDS, `Recommends: ${FONTS}, pkexec`, ...DESCRIPTION].join(
  "\n",
);
const TERMINAL_FILE_NAME = `${TERMINAL_PKG_NAME}_0.4.6-1_amd64.deb`;
const MD5 = "d41d8cd98f00b204e9800998ecf8427e";
const LONG_FILE = `usr/lib/stabledge/${"deep/".repeat(30)}file.txt`;
const POSTRM = "#!/bin/sh\nexit 0\n";
const ICON = "/usr/share/icons/hicolor/32x32/apps/stabledge.png";
const PLUGIN_DIR = TERMINAL_EXCLUDED_PLUGIN_DIRS[0].replace(/\/$/, "");
const PLUGIN_FILE = `${PLUGIN_DIR}/plugin.json`;
const KEPT_PLUGIN_FILE = "/usr/lib/stabledge/builtin-plugins/com.stabledge.other/plugin.json";
const HOST_BODY = "host program";
const TUI_BODY = "tui client";
const relative = (absolute) => absolute.slice(1);

/** 从一个绝对路径的各级上级目录（不含 /usr 以上）。 */
function parentsOf(absolute) {
  const parts = relative(absolute).split("/");
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

/**
 * 假主包里要装的文件：每一级目录都列出来，父目录在子项前面（真包就是这样）。desktop 为假时只有两种包都该留的，
 * 不像图形包。
 */
function mainData({ desktop = true, extra = [] } = {}) {
  const files = [
    [`/${LONG_FILE}`, "deep file", 0o644],
    ["/usr/share/stabledge/apparmor/stabledge", "profile", 0o644],
    [KEPT_PLUGIN_FILE, "{}", 0o644],
    ...(desktop
      ? [
          [CLI_PROGRAM, "cli", 0o755],
          [PLUGIN_FILE, "{}", 0o644],
          [MAIN_PROGRAM, "main program", 0o755],
          [DESKTOP_ENTRY_FILE, "[Desktop Entry]\n", 0o644],
          [ICON, "x".repeat(2048), 0o644],
          [SEPLUGIN_MIME_FILE, "<mime-info/>\n", 0o644],
          [UPDATE_HELPER_PROGRAM, "helper", 0o755],
          [UPDATE_POLICY_FILE, "<policyconfig/>\n", 0o644],
        ]
      : []),
    ...extra,
  ];
  const seen = new Set();
  const entries = [];
  for (const [file, body, mode] of files) {
    for (const dir of parentsOf(file)) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      entries.push(tarDir(dir));
    }
    entries.push(tarEntry(relative(file), body, { mode }));
  }
  return entries;
}

const REMOVED_FILES = [
  MAIN_PROGRAM,
  CLI_PROGRAM,
  DESKTOP_ENTRY_FILE,
  ICON,
  SEPLUGIN_MIME_FILE,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
  PLUGIN_FILE,
];
const KEPT_FILES = [`/${LONG_FILE}`, "/usr/share/stabledge/apparmor/stabledge", KEPT_PLUGIN_FILE];
const MD5SUMS = [...KEPT_FILES, ...REMOVED_FILES]
  .map((file) => `${MD5}  ${relative(file)}\n`)
  .join("");

function mainDeb(overrides = {}) {
  return debOf({
    controlFiles: { control: CONTROL, [MD5SUMS_FILE]: MD5SUMS, postrm: POSTRM },
    dataEntries: mainData(),
    ...overrides,
  });
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "terminal-deb-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 主包落盘，旁边放上另编的两个程序。 */
function writeMain(t, deb) {
  const dir = tempDir(t);
  const file = path.join(dir, "stabledge_0.4.6-1_amd64.deb");
  fs.writeFileSync(file, deb);
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const programs = {
    [HOST_PROGRAM]: path.join(bin, "stabledge-host"),
    [TUI_PROGRAM]: path.join(bin, "stabledge-tui"),
  };
  fs.writeFileSync(programs[HOST_PROGRAM], HOST_BODY);
  fs.writeFileSync(programs[TUI_PROGRAM], TUI_BODY);
  return { dir, file, outDir: path.join(dir, "terminal"), programs };
}

function dpkgDeb(args) {
  const result = spawnSync(TOOL.DPKG_DEB, args, { encoding: "utf-8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function listingOf(file) {
  return parseTarListing(dpkgDeb(["-c", file])).filter((entry) => entry.path !== "/");
}

test("重新压的级别照主包的 gzip 头：最快、最高各照原样，没说就用默认；dpkg-deb 的默认是 6", () => {
  const header = (level) => zlib.gzipSync(Buffer.from("x"), { level });
  assert.equal(gzipLevelLike(header(zlib.constants.Z_BEST_SPEED)), zlib.constants.Z_BEST_SPEED);
  assert.equal(
    gzipLevelLike(header(zlib.constants.Z_BEST_COMPRESSION)),
    zlib.constants.Z_BEST_COMPRESSION,
  );
  assert.equal(gzipLevelLike(header(undefined)), zlib.constants.Z_DEFAULT_COMPRESSION);
  assert.equal(dpkgDebLevel(zlib.constants.Z_DEFAULT_COMPRESSION), 6);
  assert.equal(dpkgDebLevel(zlib.constants.Z_BEST_SPEED), 1);
  assert.equal(dpkgDebLevel(zlib.constants.Z_BEST_COMPRESSION), 9);
});

test("control：换包名和简介，硬依赖、推荐依赖整栏换成自己的，声明和主包冲突，大小去掉的减、加上的加", () => {
  const expected = [
    `Package: ${TERMINAL_PKG_NAME}`,
    ...CONTROL_HEAD.slice(1, 3),
    "Installed-Size: 4999",
    CONTROL_HEAD[4],
    "Depends: own-lib, own-tool (>= 2)",
    "Recommends: own-font | spare-font",
    "Conflicts: stabledge",
    `Description: ${TERMINAL_PKG_SUMMARY}`,
    ...DESCRIPTION.slice(1),
  ].join("\n");
  const sizes = { removedBytes: 2148, addedBytes: 25 };
  assert.equal(
    terminalControl(CONTROL, sizes, ["own-lib", "own-tool (>= 2)"], ["own-font | spare-font"]),
    expected,
  );
  // 不给就是纯终端包自己登记的那几条；主包的硬依赖（图形库）和推荐（字体）一条也不带过来。
  const byDefault = terminalControl(CONTROL, sizes);
  const fields = parseDebFields(byDefault);
  assert.equal(fields.Depends, TERMINAL_DEPENDS[PKG_KIND.DEB].join(", "));
  assert.equal(fields.Recommends, TERMINAL_RECOMMENDS[PKG_KIND.DEB].join(", "));
  assert.ok(!byDefault.includes(FONTS));
  assert.ok(!byDefault.includes("libgtk"));
  assert.ok(!byDefault.includes("webkit"));
});

test("control：自己一条推荐也没有、主包有没有推荐依赖，都改得对", () => {
  const withRecommends = (line) => [...CONTROL_HEAD, DEPENDS, ...line, ...DESCRIPTION].join("\n");
  const none = { removedBytes: 0, addedBytes: 0 };
  const plain = parseDebFields(terminalControl(withRecommends([]), none, ["git"], []));
  assert.equal(plain.Depends, "git");
  assert.equal(plain.Recommends, undefined);
  assert.equal(plain.Conflicts, "stabledge");
  assert.equal(plain["Installed-Size"], "5000");

  const all = terminalControl(withRecommends([`Recommends: ${FONTS}`]), none, ["git"], []);
  assert.equal(parseDebFields(all).Recommends, undefined);
  assert.match(all, /\nDepends: git\nConflicts: stabledge\nDescription: /);

  const listed = terminalControl(withRecommends([]), none, ["git"], ["own-font"]);
  assert.match(listed, /\nDepends: git\nRecommends: own-font\nConflicts: stabledge\nDescription: /);
});

test("control：装好后的大小不会减到 0；加上的不足 1 KiB 也按 1 KiB 算；不像主包的一律不改", () => {
  const sized = (line, sizes = { removedBytes: 10 ** 9, addedBytes: 0 }) =>
    terminalControl(CONTROL.replace("Installed-Size: 5000", line), sizes);
  assert.equal(parseDebFields(sized("Installed-Size: 12"))["Installed-Size"], "1");
  assert.equal(
    parseDebFields(sized("Installed-Size: 12", { removedBytes: 0, addedBytes: 1 }))[
      "Installed-Size"
    ],
    "13",
  );
  assert.throws(() => sized("Installed-Size: about 5 MB"), /应为一个正整数/);
  assert.throws(() => sized("X-Other: 1"), /没有 Installed-Size 字段/);
  const zero = { removedBytes: 0, addedBytes: 0 };
  assert.throws(() => terminalControl(CONTROL.replace("stabledge\n", "other\n"), zero), /包名是/);
  for (const relation of ["Conflicts", "Breaks", "Replaces", "Provides"]) {
    const declared = CONTROL.replace("Homepage:", `${relation}: something\nHomepage:`);
    assert.throws(() => terminalControl(declared, zero), new RegExp(`主包自己声明了 ${relation}`));
  }
  assert.throws(() => terminalControl(`garbage\n${CONTROL}`, zero), /看不懂的一行/);
});

test("md5sums：去掉的文件各去掉一行，加上的各加一行，别的行原样；对不上数就报错", () => {
  const kept = terminalMd5sums(MD5SUMS, REMOVED_FILES);
  assert.equal(kept.split("\n").filter(Boolean).length, KEPT_FILES.length);
  for (const file of REMOVED_FILES) assert.ok(!kept.includes(relative(file)), file);
  assert.equal(terminalMd5sums(MD5SUMS, []), MD5SUMS);
  const added = terminalMd5sums(MD5SUMS, REMOVED_FILES, [
    { path: HOST_PROGRAM, md5: "a".repeat(32) },
  ]);
  assert.ok(added.endsWith(`${"a".repeat(32)}  ${relative(HOST_PROGRAM)}\n`));
  assert.throws(() => terminalMd5sums(MD5SUMS, ["/usr/bin/absent"]), /没有这些要去掉的文件/);
  assert.throws(() => terminalMd5sums("not a digest line\n", []), /看不懂的一行/);
});

test("文件名取自 control；清单条目的说明里有类型、权限、大小和软链的指向", () => {
  const zero = { removedBytes: 0, addedBytes: 0 };
  assert.equal(debFileName(terminalControl(CONTROL, zero)), TERMINAL_FILE_NAME);
  assert.throws(() => debFileName("Package: x\nVersion: 1\n"), /没有 Architecture 字段/);
  assert.equal(describeListed({ type: "file", mode: 0o755, size: 3, link: "" }), "file 755 3 字节");
  assert.equal(
    describeListed({ type: "link", mode: 0o777, size: 0, link: "stabledge-tui" }),
    "link 777 0 字节 → stabledge-tui",
  );
});

test(
  "改包：去掉该去掉的、加上宿主客户端软链和标记，别的条目、脚本原样，控制信息跟着改",
  NEEDS_DPKG_DEB,
  (t) => {
    const main = writeMain(t, mainDeb({ level: zlib.constants.Z_BEST_SPEED }));
    const done = buildTerminalDeb({
      mainDeb: main.file,
      outDir: main.outDir,
      programs: main.programs,
    });
    assert.equal(done.file, path.join(main.outDir, TERMINAL_FILE_NAME));
    assert.deepEqual(fs.readdirSync(main.outDir), [TERMINAL_FILE_NAME]);

    const removedPaths = done.removed.map((entry) => entry.path);
    assert.deepEqual(
      removedPaths.filter((entryPath) => REMOVED_FILES.includes(entryPath)).sort(),
      [...REMOVED_FILES].sort(),
    );
    for (const dir of [
      "/usr/share/icons",
      "/usr/share/mime",
      "/usr/libexec",
      "/usr/share/polkit-1",
      PLUGIN_DIR,
    ]) {
      assert.ok(removedPaths.includes(dir), dir);
    }

    const after = listingOf(done.file);
    assert.equal(done.kept, after.length);
    const byPath = Object.fromEntries(after.map((entry) => [entry.path, entry]));
    for (const kept of [
      "/usr",
      "/usr/share",
      "/usr/bin",
      "/usr/share/stabledge/apparmor",
      ...KEPT_FILES,
    ]) {
      assert.ok(byPath[kept], kept);
    }
    // 图形包的命令行小程序（CLI_PROGRAM）去掉以后，同一路径换成指向客户端的软链（TERMINAL_BIN_LINKS，下面单独核指向）；
    // 只认这一处是链接，别的都得没有。
    for (const gone of [...REMOVED_FILES, PLUGIN_DIR]) {
      assert.ok(!byPath[gone] || (gone === CLI_PROGRAM && byPath[gone].type === "link"), gone);
    }
    assert.deepEqual(
      [byPath[HOST_PROGRAM].mode, byPath[HOST_PROGRAM].size],
      [0o755, Buffer.byteLength(HOST_BODY)],
    );
    assert.deepEqual(
      [byPath[TUI_PROGRAM].mode, byPath[TUI_PROGRAM].size],
      [0o755, Buffer.byteLength(TUI_BODY)],
    );
    assert.deepEqual(
      [byPath["/usr/bin/stabledge"].type, byPath["/usr/bin/stabledge"].link],
      ["link", "stabledge-tui"],
    );
    assert.deepEqual([byPath[PACKAGE_KIND_FILE].mode, byPath[PACKAGE_KIND_FILE].size], [0o644, 3]);
    for (const entry of after) {
      assert.ok(
        ["root", "0"].includes(entry.owner) && ["root", "0"].includes(entry.group),
        entry.path,
      );
    }

    const control = dpkgDeb(["-f", done.file]);
    const fields = parseDebFields(control);
    assert.equal(fields.Package, TERMINAL_PKG_NAME);
    assert.equal(fields.Conflicts, "stabledge");
    assert.equal(fields.Depends, TERMINAL_DEPENDS[PKG_KIND.DEB].join(", "));
    // 去掉的普通文件一共 2114 字节，按整 KiB 减 2；加上的 12 + 10 + 3 字节，按整 KiB 加 1。
    assert.equal(fields["Installed-Size"], "4999");

    const unpacked = path.join(main.dir, "unpacked");
    dpkgDeb(["-R", done.file, unpacked]);
    const md5sums = fs.readFileSync(path.join(unpacked, "DEBIAN", MD5SUMS_FILE), "utf-8");
    for (const file of KEPT_FILES) assert.ok(md5sums.includes(relative(file)), file);
    for (const file of REMOVED_FILES) assert.ok(!md5sums.includes(`  ${relative(file)}\n`), file);
    assert.ok(md5sums.includes(relative(HOST_PROGRAM)));
    assert.ok(md5sums.includes(relative(PACKAGE_KIND_FILE)));
    assert.ok(!md5sums.includes("  usr/bin/stabledge\n"));
    assert.equal(fs.readFileSync(path.join(unpacked, "DEBIAN", "postrm"), "utf-8"), POSTRM);
    assert.equal(
      fs.readFileSync(path.join(unpacked, relative(PACKAGE_KIND_FILE)), "utf-8"),
      PKG_KIND.DEB,
    );
    assert.equal(fs.readFileSync(path.join(unpacked, relative(HOST_PROGRAM)), "utf-8"), HOST_BODY);
  },
);

test("改包：给的程序不对、不是 ar 归档，都报错且不留下任何文件", (t) => {
  const main = writeMain(t, mainDeb());
  assert.throws(
    () =>
      buildTerminalDeb({
        mainDeb: main.file,
        outDir: main.outDir,
        programs: { [HOST_PROGRAM]: main.programs[HOST_PROGRAM] },
      }),
    /缺 \/usr\/bin\/stabledge-tui/,
  );
  const bad = writeMain(t, Buffer.from("PK\u0003\u0004 not a deb"));
  assert.throws(
    () => buildTerminalDeb({ mainDeb: bad.file, outDir: bad.outDir, programs: bad.programs }),
    /不是 ar 归档/,
  );
  for (const one of [main, bad]) assert.ok(!fs.existsSync(one.outDir));
});

test(
  "改包：不像图形包、主包里已经有纯终端包另加的、压法不对、没有 md5sums，都报错且不留下任何文件",
  NEEDS_DPKG_DEB,
  (t) => {
    const cases = [
      [
        debOf({
          controlFiles: { control: CONTROL, [MD5SUMS_FILE]: MD5SUMS },
          dataEntries: mainData({ desktop: false }),
        }),
        /不像图形包/,
      ],
      [
        mainDeb({ dataEntries: mainData({ extra: [[TUI_PROGRAM, "old tui", 0o755]] }) }),
        /stabledge-tui 在去掉该去掉的以后还在/,
      ],
      [mainDeb({ dataMember: "data.tar.xz" }), /只认 gzip 压的/],
      [debOf({ controlFiles: { control: CONTROL }, dataEntries: mainData() }), /没有 md5sums 文件/],
    ];
    for (const [deb, message] of cases) {
      const main = writeMain(t, deb);
      assert.throws(
        () =>
          buildTerminalDeb({ mainDeb: main.file, outDir: main.outDir, programs: main.programs }),
        message,
      );
      const left = fs.existsSync(main.outDir) ? fs.readdirSync(main.outDir) : [];
      assert.deepEqual(left, [], String(message));
    }
  },
);

test("改包：新包不许盖掉主包", NEEDS_DPKG_DEB, (t) => {
  // 主包的文件正好叫纯终端包该叫的名字、新包又要放进同一个目录。
  const deb = mainDeb();
  const main = writeMain(t, deb);
  const file = path.join(main.dir, TERMINAL_FILE_NAME);
  fs.renameSync(main.file, file);
  assert.throws(
    () => buildTerminalDeb({ mainDeb: file, outDir: main.dir, programs: main.programs }),
    /新包会盖掉主包/,
  );
  assert.ok(fs.readFileSync(file).equals(deb));
});
