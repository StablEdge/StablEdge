import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";

import { applyDebRevision, requiredRevision, rpmReleaseConfig } from "./apply-revision.mjs";
import {
  DEB_CONTROL_MEMBER,
  arParts,
  controlWithRevision,
  debWithRevision,
  parseAr,
  rewriteControlInTar,
  rewriteFilesInTar,
} from "./deb-archive.mjs";
import { PACKAGE_REVISION_FILE } from "./package-constants.mjs";

const VERSION = "0.4.5";
const REVISION = "1";
const REVISED = `${VERSION}-${REVISION}`;
const PLAIN_NAME = `stabledge_${VERSION}_amd64.deb`;
const REVISED_NAME = `stabledge_${REVISED}_amd64.deb`;
const CONTROL = [
  "Package: stabledge",
  `Version: ${VERSION}`,
  "Architecture: amd64",
  "Depends: git, bubblewrap",
  "Description: StablEdge desktop AI agent",
  " Version: 这一行是说明的续行，不是字段",
  "",
].join("\n");
const MD5SUMS = "d41d8cd98f00b204e9800998ecf8427e  usr/bin/stabledge\n";
/** 奇数个字节：ar 里要补一个对齐用的换行。 */
const DATA = Buffer.from("pretend this is data.tar.gz");
const BLOCK = 512;

function tarEntry(name, content) {
  const body = Buffer.from(content, "utf-8");
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, "latin1");
  header.write("0000644\0", 100, "latin1");
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124, "latin1");
  header.write("0", 156, "latin1");
  header.write("ustar\0" + "00", 257, "latin1");
  header.fill(" ", 148, 156);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return Buffer.concat([
    header,
    body,
    Buffer.alloc(Math.ceil(body.length / BLOCK) * BLOCK - body.length),
  ]);
}

function tarOf(entries) {
  const blocks = Object.entries(entries).map(([name, content]) => tarEntry(name, content));
  return Buffer.concat([...blocks, Buffer.alloc(2 * BLOCK)]);
}

function arMember(name, data) {
  const header = Buffer.alloc(60, " ");
  header.write(name, 0, "latin1");
  header.write("0", 16, "latin1");
  header.write("0", 28, "latin1");
  header.write("0", 34, "latin1");
  header.write("100644", 40, "latin1");
  header.write(String(data.length), 48, "latin1");
  header.write("`\n", 58, "latin1");
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2, "\n")]);
}

function buildDeb({ control = CONTROL, controlName = "control", memberSuffix = "" } = {}) {
  const controlTar = tarOf({ [controlName]: control, md5sums: MD5SUMS });
  return Buffer.concat([
    Buffer.from("!<arch>\n", "latin1"),
    arMember(`debian-binary${memberSuffix}`, Buffer.from("2.0\n")),
    arMember(`${DEB_CONTROL_MEMBER}${memberSuffix}`, zlib.gzipSync(controlTar)),
    arMember(`data.tar.gz${memberSuffix}`, DATA),
  ]);
}

function controlOf(deb) {
  const member = parseAr(deb).find((item) => item.name === DEB_CONTROL_MEMBER);
  let seen;
  rewriteControlInTar(zlib.gunzipSync(member.data), (text) => {
    seen = text;
    return text;
  });
  return seen;
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deb-archive-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("ar：读进来再写出去一个字节不差，两种成员名写法都认", () => {
  for (const memberSuffix of ["", "/"]) {
    const deb = buildDeb({ memberSuffix });
    const members = parseAr(deb);
    assert.deepEqual(
      members.map((member) => member.name),
      ["debian-binary", DEB_CONTROL_MEMBER, "data.tar.gz"],
    );
    assert.ok(Buffer.concat(arParts(members)).equals(deb));
  }
  assert.throws(() => parseAr(Buffer.from("PK\u0003\u0004 not ar")), /不是 ar 归档/);
  assert.throws(() => parseAr(buildDeb().subarray(0, 100)), /不完整或已损坏/);
});

test("control：只改 Version 字段那一行，文件名带上修订号", () => {
  const done = controlWithRevision(CONTROL, VERSION, REVISION);
  assert.equal(done.changed, true);
  assert.equal(done.version, REVISED);
  assert.equal(done.fileName, REVISED_NAME);
  assert.equal(done.text, CONTROL.replace(`\nVersion: ${VERSION}\n`, `\nVersion: ${REVISED}\n`));
  const again = controlWithRevision(done.text, VERSION, REVISION);
  assert.equal(again.changed, false);
  assert.equal(again.text, done.text);
});

test("control：版本对不上、带着别的修订号、缺字段，都不动手", () => {
  assert.throws(
    () => controlWithRevision(CONTROL, "0.4.6", REVISION),
    /版本是 0\.4\.5，应为 0\.4\.6/,
  );
  const other = CONTROL.replace(`Version: ${VERSION}`, `Version: ${VERSION}-2`);
  assert.throws(() => controlWithRevision(other, VERSION, REVISION), /版本是 0\.4\.5-2/);
  const noArch = CONTROL.replace("Architecture: amd64\n", "");
  assert.throws(() => controlWithRevision(noArch, VERSION, REVISION), /没有 Architecture 字段/);
});

test("tar：一次改几个文件，变长变短都对，没点名的原样；点了名却找不到就报错", () => {
  const postrm = "#!/bin/sh\nexit 0\n";
  const tar = tarOf({ "./control": CONTROL, md5sums: MD5SUMS, postrm });
  const longer = "x".repeat(BLOCK + 1);
  const done = rewriteFilesInTar(tar, { control: () => longer, md5sums: () => "" });
  assert.equal(done.length % BLOCK, 0);
  const seen = {};
  const read = (name) => (text) => {
    seen[name] = text;
    return text;
  };
  const again = rewriteFilesInTar(done, {
    control: read("control"),
    md5sums: read("md5sums"),
    postrm: read("postrm"),
  });
  assert.deepEqual(seen, { control: longer, md5sums: "", postrm });
  // 什么都没改时一个字节不差（头里的大小和校验和重写出来和原来一样）。
  assert.ok(again.equals(done));
  assert.ok(rewriteFilesInTar(tar, {}).equals(tar));
  assert.throws(
    () => rewriteFilesInTar(tar, { control: (text) => text, triggers: (text) => text }),
    /控制信息里没有 triggers 文件/,
  );
  assert.throws(() => rewriteFilesInTar(tar.subarray(0, BLOCK + 10), {}), /不完整或已损坏/);
});

test("deb：补上修订号后要装的文件和别的控制文件原样不动", () => {
  for (const controlName of ["control", "./control"]) {
    const deb = buildDeb({ controlName });
    const done = debWithRevision(deb, VERSION, REVISION);
    assert.equal(done.changed, true);
    assert.equal(done.fileName, REVISED_NAME);
    const revised = Buffer.concat(done.parts);
    const [binary, control, data] = parseAr(revised);
    assert.equal(binary.data.toString(), "2.0\n");
    assert.ok(data.data.equals(DATA));
    assert.match(controlOf(revised), new RegExp(`^Version: ${REVISED}$`, "m"));
    const tar = zlib.gunzipSync(control.data);
    assert.equal(tar.length % BLOCK, 0);
    assert.ok(tar.includes(Buffer.from(MD5SUMS)));
    const again = debWithRevision(revised, VERSION, REVISION);
    assert.equal(again.changed, false);
    assert.equal(again.parts[0], revised);
  }
});

test("deb：没有控制信息、控制信息里没有 control 文件，报清楚", () => {
  const noControl = Buffer.concat([
    Buffer.from("!<arch>\n", "latin1"),
    arMember("debian-binary", Buffer.from("2.0\n")),
  ]);
  assert.throws(
    () => debWithRevision(noControl, VERSION, REVISION),
    /没有 control\.tar\.gz（有：debian-binary）/,
  );
  const renamed = buildDeb({ controlName: "kontrol" });
  assert.throws(() => debWithRevision(renamed, VERSION, REVISION), /没有 control 文件/);
});

test("落盘：新文件改名带修订号，原文件不留，重跑一遍不出错", (t) => {
  const dir = tempDir(t);
  const source = path.join(dir, PLAIN_NAME);
  fs.writeFileSync(source, buildDeb());
  const done = applyDebRevision(source, VERSION, REVISION);
  assert.deepEqual(done, { file: path.join(dir, REVISED_NAME), version: REVISED, changed: true });
  assert.deepEqual(fs.readdirSync(dir), [REVISED_NAME]);
  const again = applyDebRevision(done.file, VERSION, REVISION);
  assert.deepEqual(again, { ...done, changed: false });
  assert.deepEqual(fs.readdirSync(dir), [REVISED_NAME]);
});

test("落盘后的包 dpkg-deb 认：版本、控制文件、数据成员都读得出", (t) => {
  if (spawnSync("dpkg-deb", ["--version"]).status !== 0) {
    t.skip("这台机器没有 dpkg-deb");
    return;
  }
  const dir = tempDir(t);
  const source = path.join(dir, PLAIN_NAME);
  const data = zlib.gzipSync(tarOf({ "./hello.txt": "hello\n" }));
  const controlTar = zlib.gzipSync(tarOf({ control: CONTROL, md5sums: MD5SUMS }));
  fs.writeFileSync(
    source,
    Buffer.concat([
      Buffer.from("!<arch>\n", "latin1"),
      arMember("debian-binary", Buffer.from("2.0\n")),
      arMember(DEB_CONTROL_MEMBER, controlTar),
      arMember("data.tar.gz", data),
    ]),
  );
  const { file } = applyDebRevision(source, VERSION, REVISION);
  const version = spawnSync("dpkg-deb", ["-f", file, "Version"], { encoding: "utf-8" });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), REVISED);
  const listing = spawnSync("dpkg-deb", ["-c", file], { encoding: "utf-8" });
  assert.equal(listing.status, 0, listing.stderr);
  assert.match(listing.stdout, /hello\.txt/);
  const control = spawnSync("dpkg-deb", ["-I", file, "md5sums"], { encoding: "utf-8" });
  assert.equal(control.stdout, MD5SUMS, control.stderr);
});

test("修订号：只认仓库里的文件；rpm 的 release 用同一个值", (t) => {
  const root = tempDir(t);
  assert.throws(() => requiredRevision(root), /没有修订号文件/);
  const file = path.join(root, PACKAGE_REVISION_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "2\n");
  assert.equal(requiredRevision(root), "2");
  fs.writeFileSync(file, "02\n");
  assert.throws(() => requiredRevision(root), /应为一个正整数/);
  assert.deepEqual(rpmReleaseConfig("2"), { bundle: { linux: { rpm: { release: "2" } } } });
});
