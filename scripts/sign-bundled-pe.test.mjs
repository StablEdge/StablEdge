import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  bundleSignDirs,
  findPeFiles,
  gitTrackedFiles,
  isPeName,
  isUnsignableDir,
  parseArgs,
  signBundledDirs,
  signBundledPe,
} from "./sign-bundled-pe.mjs";

const MZ = Buffer.from("MZ\x90\x00", "latin1");

function verifier(valid) {
  return (files) => ([files].flat().every((f) => valid.has(f)) ? 0 : 1);
}

test("only .exe / .dll / .pyd / .node count as PE, case-insensitively", () => {
  for (const name of ["a.exe", "b.DLL", "_pydantic_core.cp313-win_amd64.pyd", "x.node"]) {
    assert.ok(isPeName(name), name);
  }
  for (const name of ["a.py", "b.pyc", "c.dll.txt", "README", "d.so", "e.pdb"]) {
    assert.ok(!isPeName(name), name);
  }
});

test("findPeFiles walks subdirectories and skips files without an MZ header", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sign-bundled-pe-"));
  try {
    fs.mkdirSync(path.join(root, "pkg", "sub"), { recursive: true });
    fs.writeFileSync(path.join(root, "a.dll"), MZ);
    fs.writeFileSync(path.join(root, "notes.txt"), MZ);
    fs.writeFileSync(path.join(root, "pkg", "fake.pyd"), "not a pe");
    fs.writeFileSync(path.join(root, "pkg", "sub", "m.pyd"), MZ);
    assert.deepEqual(findPeFiles([root]), [
      path.join(root, "a.dll"),
      path.join(root, "pkg", "sub", "m.pyd"),
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("findPeFiles skips the PyInstaller bootloader templates (signing them breaks the onefile exe)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sign-bundled-pe-"));
  try {
    const boot = path.join(root, "PyInstaller", "bootloader", "Windows-64bit-intel");
    fs.mkdirSync(boot, { recursive: true });
    fs.writeFileSync(path.join(boot, "run.exe"), MZ);
    fs.writeFileSync(path.join(root, "PyInstaller", "loader.pyd"), MZ);
    assert.ok(isUnsignableDir(path.join(root, "pyinstaller", "BOOTLOADER")));
    assert.ok(!isUnsignableDir(path.join(root, "PyInstaller")));
    assert.deepEqual(findPeFiles([root]), [path.join(root, "PyInstaller", "loader.pyd")]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("dry-run lists the unsigned files and never calls signtool sign", () => {
  const sign = () => assert.fail("dry-run must not sign");
  const result = signBundledPe(["a.dll", "b.pyd", "c.exe"], {
    dryRun: true,
    verify: verifier(new Set(["a.dll"])),
    sign,
  });
  assert.deepEqual(result, { total: 3, pending: ["b.pyd", "c.exe"], failed: [] });
});

test("only files that are not Valid are handed to signtool, then verified again", () => {
  const valid = new Set(["a.dll"]);
  const signedBatches = [];
  const result = signBundledPe(["a.dll", "b.pyd", "c.exe"], {
    dryRun: false,
    verify: verifier(valid),
    sign: (files) => {
      signedBatches.push(files);
      for (const f of files) valid.add(f);
      return [];
    },
  });
  assert.deepEqual(signedBatches, [["b.pyd", "c.exe"]]);
  assert.deepEqual(result.failed, []);
});

test("nothing to sign means signtool is not called", () => {
  const result = signBundledPe(["a.dll"], {
    dryRun: false,
    verify: () => 0,
    sign: () => assert.fail("no unsigned file, no signtool call"),
  });
  assert.deepEqual(result.pending, []);
});

test("failed batches and files still invalid after signing are reported", () => {
  const valid = new Set();
  const result = signBundledPe(["a.dll", "b.pyd", "c.exe"], {
    dryRun: false,
    verify: verifier(valid),
    // a.dll 那批签失败；b.pyd 签上了；c.exe signtool 说成功但验签仍不过。
    sign: () => {
      valid.add("b.pyd");
      return [["a.dll"]];
    },
  });
  assert.deepEqual(result.failed.sort(), ["a.dll", "c.exe"]);
});

test("command line: flags and directories; --if-signing is still accepted", () => {
  assert.deepEqual(parseArgs(["--dry-run", "a", "b"]), {
    dryRun: true,
    dirs: ["a", "b"],
    unknown: [],
  });
  assert.deepEqual(parseArgs(["--if-signing", "x"]), { dryRun: false, dirs: ["x"], unknown: [] });
  assert.deepEqual(parseArgs(["--force", "x"]).unknown, ["--force"]);
});

const CREDS = {
  WINDOWS_SIGNING_CERT_THUMBPRINT: "AB",
  WINDOWS_SIGNING_TIMESTAMP_URL: "http://ts.example.test",
};

function dirsRun(env, extra = {}) {
  const out = [];
  const code = signBundledDirs([os.tmpdir()], {
    env,
    platform: "win32",
    log: (l) => out.push(l),
    error: (l) => out.push(l),
    findPe: () => assert.fail("must not scan"),
    tracked: () => new Set(),
    verify: () => assert.fail("must not verify"),
    sign: () => assert.fail("must not sign"),
    ...extra,
  });
  return { code, out };
}

test("signing env incomplete or switched off: skip with exit 0, nothing scanned", () => {
  assert.equal(dirsRun({}).code, 0);
  assert.equal(dirsRun({ WINDOWS_SIGNING_CERT_THUMBPRINT: "AB" }).code, 0);
  assert.equal(dirsRun({ ...CREDS, STABLEDGE_RELEASE_SIGNED: "0" }).code, 0);
  assert.equal(dirsRun(CREDS, { platform: "linux" }).code, 0);
});

test("STABLEDGE_RELEASE_SIGNED=1 without credentials fails instead of silently skipping", () => {
  assert.equal(dirsRun({ STABLEDGE_RELEASE_SIGNED: "1" }).code, 1);
});

test("--dry-run lists pending files even without credentials and exits 0", () => {
  const pending = path.join(os.tmpdir(), "a.dll");
  const { code, out } = dirsRun(
    {},
    {
      dryRun: true,
      findPe: () => [pending],
      verify: () => 1,
    },
  );
  assert.equal(code, 0);
  assert.ok(out.some((l) => l.includes(pending)));
});

test("git-tracked PE files are never auto-signed, only reported", () => {
  const tracked = path.join(os.tmpdir(), "ffmpeg.exe");
  const fresh = path.join(os.tmpdir(), "m.pyd");
  const signed = [];
  const { code, out } = dirsRun(CREDS, {
    findPe: () => [tracked, fresh],
    tracked: () => new Set([tracked.toLowerCase()]),
    verify: (f) => ([f].flat().every((x) => signed.includes(x)) ? 0 : 1),
    sign: (files) => {
      signed.push(...files);
      return [];
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(signed, [fresh]);
  assert.ok(out.some((l) => l.includes(tracked)));
});

test("a file that cannot be signed makes the exit code 1", () => {
  const file = path.join(os.tmpdir(), "m.pyd");
  const { code } = dirsRun(CREDS, {
    findPe: () => [file],
    verify: () => 1,
    sign: (files) => [files],
  });
  assert.equal(code, 1);
});

test("git ls-files output maps to absolute lower-case paths, git errors mean nothing tracked", () => {
  const dir = path.join(os.tmpdir(), "Res");
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push(opts);
    return { status: 0, stdout: "ffmpeg/FFmpeg.exe\0wt/wt.exe\0" };
  };
  const tracked = gitTrackedFiles([dir], { spawn });
  assert.ok(tracked.has(path.join(dir, "ffmpeg", "FFmpeg.exe").toLowerCase()));
  assert.equal(tracked.size, 2);
  assert.equal(calls[0].windowsHide, true);
  assert.equal(gitTrackedFiles([dir], { spawn: () => ({ status: 128, stdout: "" }) }).size, 0);
});

test("release signs all of src-tauri/resources plus bundle.resources directories outside it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bundle-sign-dirs-"));
  try {
    for (const d of ["src-tauri/resources/python", "node_modules/esbuild", "plugin/p/payload"]) {
      fs.mkdirSync(path.join(root, d), { recursive: true });
    }
    fs.writeFileSync(path.join(root, "plugin", "p", "plugin.json"), "{}");
    const resources = {
      "resources/python/": "python/",
      "../node_modules/esbuild/": "x/esbuild/",
      "../plugin/p/plugin.json": "p/plugin.json",
      "../plugin/p/payload/": "p/payload/",
      "../missing/": "m/",
    };
    fs.writeFileSync(
      path.join(root, "src-tauri", "tauri.conf.json"),
      JSON.stringify({ bundle: { resources } }),
    );
    assert.deepEqual(bundleSignDirs(root), [
      path.join("src-tauri", "resources"),
      path.join("node_modules", "esbuild"),
      path.join("plugin", "p", "payload"),
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
