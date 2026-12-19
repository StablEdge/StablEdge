/**
 * rpm 卸载后脚本（src-tauri/linux/rpm-postun.sh）的行为：真卸载时删安装目录下的空目录、删更新安装
 * 小程序的缓存目录、删小程序装在里面的那个目录和随包文档的目录（空了才删），别的情况什么都不动。
 * 脚本里的四个目录是写死的（它以 root 身份跑，不留从外面改目录的口子），这里把那四行换成临时目录再执行。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DOC_DIR,
  INSTALL_PREFIX,
  PKG_KIND,
  REGISTERED_HOOKS,
  TOOL,
  UPDATE_CACHE_DIR,
  UPDATE_HELPER_CONSTANTS_SOURCE,
  UPDATE_HELPER_DIR,
} from "./package-constants.mjs";

const REPO_ROOT_URL = new URL("../../", import.meta.url);
const SOURCE_URL = new URL(REGISTERED_HOOKS[PKG_KIND.RPM].POSTUN, REPO_ROOT_URL);
const ROOT_LINE = `ROOT=${INSTALL_PREFIX}\n`;
const CACHE_LINE = `CACHE=${UPDATE_CACHE_DIR}\n`;
const HELPER_DIR_LINE = `HELPER_DIR=${UPDATE_HELPER_DIR}\n`;
const DOC_DIR_LINE = `DOC_DIR=${DOC_DIR}\n`;
/** deb 卸载后脚本里写缓存目录的那一行，和小程序源码里定这个目录的那一行。 */
const DEB_CACHE_LINE = `\nCACHE_DIR=${UPDATE_CACHE_DIR}\n`;
const HELPER_CACHE_LINE = `pub const ADMIN_CACHE_DIR: &str = "${UPDATE_CACHE_DIR}";`;
/** 没有缓存目录的场景里代替它的名字：在临时目录下，从不创建。 */
const NO_CACHE = "no-cache";
/** 包没带小程序的场景里代替它那个目录的名字：同样在临时目录下，从不创建。 */
const NO_HELPER_DIR = "no-helper-dir";
/** 包没带文档的场景里代替文档目录的名字：同样在临时目录下，从不创建。 */
const NO_DOC_DIR = "no-doc-dir";
/** rpm 传给脚本的第一个参数：事务结束后这个包还剩几份。 */
const REMOVAL = "0";
const UPGRADE = "1";
/** 包装好后的目录形状：有深有浅，带以点开头的名字（三种通配各中一个）。 */
const TREE = ["ffmpeg", "node/bin", "python/lib/python3.12/site-packages/.libs", "python/..odd/x"];
const NO_SHELL = process.platform === "win32" && "要用 sh 执行脚本";

function withTempDir(run) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rpm-postun-test-"));
  try {
    run(base);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function makeTree(root) {
  for (const dir of TREE) fs.mkdirSync(path.join(root, dir), { recursive: true });
  return root;
}

/** 小程序留下的样子：缓存目录下一个 update 目录，里面是装过的那个包。 */
const CACHED_PACKAGE = "stabledge.rpm";
const cachedFiles = (cache) => fs.readdirSync(path.join(cache, "update"));

function makeCache(cache) {
  fs.mkdirSync(path.join(cache, "update"), { recursive: true });
  fs.writeFileSync(path.join(cache, "update", CACHED_PACKAGE), "package");
  return cache;
}

/** 加在脚本开头的一行：让它找不到任何外部命令（rmdir 来自 coreutils，包的依赖里没有列它）。 */
const NO_EXTERNAL_COMMANDS = "PATH=/nonexistent-for-this-test\n";

/**
 * 以 root 指向的目录代替安装目录、cache 指向的目录代替缓存目录执行脚本；脚本任何时候都应当安静地
 * 以 0 结束。setup 是插在脚本开头的几行 shell，没有就传空串。cache、helperDir、docDir 不给时用安装目录旁边
 * 一个不存在的名字：系统里真的那几个目录任何时候都不碰。
 */
function runPostun(
  root,
  args,
  setup,
  cache = path.join(path.dirname(root), NO_CACHE),
  helperDir = path.join(path.dirname(root), NO_HELPER_DIR),
  docDir = path.join(path.dirname(root), NO_DOC_DIR),
) {
  const source = fs.readFileSync(SOURCE_URL, "utf-8");
  assert.equal(source.split(HELPER_DIR_LINE).length, 2, "小程序的目录应当只写一处，并和登记的一致");
  assert.equal(source.split(UPDATE_HELPER_DIR).length, 2, "小程序的目录不该在别处再出现");
  assert.equal(source.split(DOC_DIR_LINE).length, 2, "文档目录应当只写一处，并和布局里的一致");
  assert.equal(source.split(DOC_DIR).length, 2, "文档目录不该在别处再出现");
  assert.equal(source.split(ROOT_LINE).length, 2, "安装目录应当只写一处，并和包检查里的一致");
  assert.equal(source.split(CACHE_LINE).length, 2, "缓存目录应当只写一处，并和登记的一致");
  assert.equal(source.split(UPDATE_CACHE_DIR).length, 2, "缓存目录的路径不该在别处再出现");
  const result = spawnSync(TOOL.SHELL, ["-s", "--", ...args], {
    input: source
      .replace(ROOT_LINE, `ROOT='${root}'\n${setup}`)
      .replace(CACHE_LINE, `CACHE='${cache}'\n`)
      .replace(HELPER_DIR_LINE, `HELPER_DIR='${helperDir}'\n`)
      .replace(DOC_DIR_LINE, `DOC_DIR='${docDir}'\n`),
    encoding: "utf-8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(`${result.stdout}${result.stderr}`, "");
}

const present = (root) => TREE.filter((dir) => fs.existsSync(path.join(root, dir)));

test("真卸载（参数 0）：整棵空目录连同安装目录本身都删掉", { skip: NO_SHELL }, () => {
  withTempDir((base) => {
    const root = makeTree(path.join(base, "root"));
    runPostun(root, [REMOVAL], "");
    assert.equal(fs.existsSync(root), false);
    assert.deepEqual(fs.readdirSync(base), []);
  });
});

test("升级、重装（参数 1 或更大）和没给参数：什么都不动", { skip: NO_SHELL }, () => {
  withTempDir((base) => {
    const root = makeTree(path.join(base, "root"));
    for (const args of [[UPGRADE], ["2"], [], [""], ["00"]]) {
      runPostun(root, args, "");
      assert.deepEqual(present(root), TREE, JSON.stringify(args));
    }
  });
});

test("目录里还有文件：文件和它上面的各层目录留着，别的空目录照删", { skip: NO_SHELL }, () => {
  withTempDir((base) => {
    const root = makeTree(path.join(base, "root"));
    const kept = path.join(root, "python/lib/python3.12/kept.pyc");
    fs.writeFileSync(kept, "x");
    runPostun(root, [REMOVAL], "");
    assert.equal(fs.readFileSync(kept, "utf-8"), "x");
    assert.deepEqual(fs.readdirSync(root), ["python"]);
    assert.deepEqual(fs.readdirSync(path.join(root, "python")), ["lib"]);
    assert.deepEqual(fs.readdirSync(path.dirname(kept)), ["kept.pyc"]);
  });
});

test("符号链接不跟：链接指向的目录不动；安装目录本身是链接时什么都不做", { skip: NO_SHELL }, () => {
  withTempDir((base) => {
    const outside = makeTree(path.join(base, "outside"));
    const root = makeTree(path.join(base, "root"));
    fs.symlinkSync(outside, path.join(root, "node/link"));
    runPostun(root, [REMOVAL], "");
    assert.deepEqual(present(outside), TREE);
    // 链接本身算一个文件：它和它上面的目录留着，其余删掉。
    assert.deepEqual(fs.readdirSync(root), ["node"]);
    assert.deepEqual(fs.readdirSync(path.join(root, "node")), ["link"]);

    const alias = path.join(base, "alias");
    fs.symlinkSync(outside, alias);
    runPostun(alias, [REMOVAL], "");
    assert.deepEqual(present(outside), TREE);
  });
});

test("安装目录已经不在：安静地结束", { skip: NO_SHELL }, () => {
  withTempDir((base) => runPostun(path.join(base, "gone"), [REMOVAL], ""));
});

// 包的依赖里没有列 coreutils。真碰上没有 rmdir、rm 的系统，结果是东西留着，卸载本身不会因此失败。
test("找不到 rmdir、rm：什么都不删，照样安静地以 0 结束", { skip: NO_SHELL }, () => {
  withTempDir((base) => {
    const root = makeTree(path.join(base, "root"));
    const cache = makeCache(path.join(base, "cache"));
    runPostun(root, [REMOVAL], NO_EXTERNAL_COMMANDS, cache);
    assert.deepEqual(present(root), TREE);
    assert.deepEqual(cachedFiles(cache), [CACHED_PACKAGE]);
  });
});

test("缓存目录：真卸载时整个删掉，安装目录不在了也照删，旁边的不动", { skip: NO_SHELL }, () => {
  withTempDir((base) => {
    const root = makeTree(path.join(base, "root"));
    const cache = makeCache(path.join(base, "cache"));
    const sibling = makeCache(path.join(base, "cache-of-something-else"));
    runPostun(root, [REMOVAL], "", cache);
    assert.equal(fs.existsSync(cache), false);
    assert.equal(fs.existsSync(root), false);
    runPostun(path.join(base, "gone"), [REMOVAL], "", makeCache(cache));
    assert.equal(fs.existsSync(cache), false);
    assert.deepEqual(cachedFiles(sibling), [CACHED_PACKAGE]);
  });
});

// 升级时小程序可能正从缓存目录里装包。
test("缓存目录：升级、重装和没给参数时不动", { skip: NO_SHELL }, () => {
  withTempDir((base) => {
    const root = makeTree(path.join(base, "root"));
    const cache = makeCache(path.join(base, "cache"));
    for (const args of [[UPGRADE], ["2"], [], [""], ["00"]]) {
      runPostun(root, args, "", cache);
      assert.deepEqual(cachedFiles(cache), [CACHED_PACKAGE], JSON.stringify(args));
    }
  });
});

test("缓存目录的位置上是符号链接或普通文件：不跟、不删", { skip: NO_SHELL }, () => {
  withTempDir((base) => {
    const root = makeTree(path.join(base, "root"));
    const outside = makeCache(path.join(base, "outside"));
    const link = path.join(base, "cache");
    fs.symlinkSync(outside, link);
    runPostun(root, [REMOVAL], "", link);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.deepEqual(cachedFiles(outside), [CACHED_PACKAGE]);

    const file = path.join(base, "cache-file");
    fs.writeFileSync(file, "x");
    runPostun(makeTree(root), [REMOVAL], "", file);
    assert.equal(fs.readFileSync(file, "utf-8"), "x");
  });
});

test(
  "小程序的目录：真卸载时空了就删，安装目录不在了也照删；升级、重装和没给参数时不动",
  { skip: NO_SHELL },
  () => {
    withTempDir((base) => {
      const root = makeTree(path.join(base, "root"));
      const helperDir = path.join(base, "helper");
      fs.mkdirSync(helperDir);
      for (const args of [[UPGRADE], ["2"], [], [""], ["00"]]) {
        runPostun(root, args, "", undefined, helperDir);
        assert.equal(fs.existsSync(helperDir), true, JSON.stringify(args));
      }
      runPostun(root, [REMOVAL], "", undefined, helperDir);
      assert.equal(fs.existsSync(helperDir), false);
      fs.mkdirSync(helperDir);
      runPostun(path.join(base, "gone"), [REMOVAL], "", undefined, helperDir);
      assert.equal(fs.existsSync(helperDir), false);
    });
  },
);

test("小程序的目录：里面还有东西、或者那个位置上是符号链接时不删", { skip: NO_SHELL }, () => {
  withTempDir((base) => {
    const helperDir = path.join(base, "helper");
    fs.mkdirSync(path.join(helperDir, "kept-dir"), { recursive: true });
    runPostun(makeTree(path.join(base, "root")), [REMOVAL], "", undefined, helperDir);
    // 只删这一层：里面的空目录不是包装的，不替别人删。
    assert.deepEqual(fs.readdirSync(helperDir), ["kept-dir"]);

    const outside = path.join(base, "outside");
    fs.mkdirSync(outside);
    const link = path.join(base, "helper-link");
    fs.symlinkSync(outside, link);
    runPostun(makeTree(path.join(base, "root")), [REMOVAL], "", undefined, link);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.existsSync(outside), true);
  });
});

// 12-15 Fedora 44：Me 包卸载后留下空的 /usr/share/doc/stabledge-me（rpm 只登记了里面的文件）。
test(
  "文档目录：真卸载时空了就删；升级、重装、没给参数，里面还有东西，或者是符号链接时不动",
  { skip: NO_SHELL },
  () => {
    withTempDir((base) => {
      const root = makeTree(path.join(base, "root"));
      const docDir = path.join(base, "doc");
      fs.mkdirSync(docDir);
      for (const args of [[UPGRADE], ["2"], [], [""], ["00"]]) {
        runPostun(root, args, "", undefined, undefined, docDir);
        assert.equal(fs.existsSync(docDir), true, JSON.stringify(args));
      }
      runPostun(root, [REMOVAL], "", undefined, undefined, docDir);
      assert.equal(fs.existsSync(docDir), false);

      fs.mkdirSync(docDir);
      fs.writeFileSync(path.join(docDir, "kept.md"), "x");
      runPostun(path.join(base, "gone"), [REMOVAL], "", undefined, undefined, docDir);
      assert.deepEqual(fs.readdirSync(docDir), ["kept.md"]);

      const outside = path.join(base, "outside");
      fs.mkdirSync(outside);
      const link = path.join(base, "doc-link");
      fs.symlinkSync(outside, link);
      runPostun(path.join(base, "gone"), [REMOVAL], "", undefined, undefined, link);
      assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
      assert.equal(fs.existsSync(outside), true);
    });
  },
);

// 三处各写了一遍这个路径（脚本以 root 跑，不从外面读配置），哪一处改了另外两处不跟着改，卸载就清不干净。
test("缓存目录的路径：rpm 脚本、deb 脚本、小程序源码三处一致", () => {
  const read = (source) => fs.readFileSync(new URL(source, REPO_ROOT_URL), "utf-8");
  assert.equal(read(REGISTERED_HOOKS[PKG_KIND.RPM].POSTUN).split(CACHE_LINE).length, 2);
  const deb = read(REGISTERED_HOOKS[PKG_KIND.DEB].postrm);
  assert.equal(deb.split(DEB_CACHE_LINE).length, 2);
  assert.equal(deb.split(UPDATE_CACHE_DIR).length, 2, "deb 脚本里这个路径不该在别处再出现");
  assert.equal(read(UPDATE_HELPER_CONSTANTS_SOURCE).split(HELPER_CACHE_LINE).length, 2);
});
