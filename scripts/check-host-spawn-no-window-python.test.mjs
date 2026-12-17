import assert from "node:assert/strict";
import { test } from "node:test";

import { RULE, findSpawnViolations } from "./check-host-spawn-no-window.mjs";
import { maskPython } from "./check-host-spawn-no-window-python.mjs";

const APP = "python/app";
const CONNECTOR = "python/connector_app";
const APP_HELPER = `${APP}/process/no_window.py`;
const CONNECTOR_HELPER = `${CONNECTOR}/no_window.py`;
const HELPER_SOURCE =
  "import sys\n\nCREATE_NO_WINDOW: int = 0x08000000\n\n\n" +
  "def no_window_kwargs(platform: str | None = None) -> dict[str, int]:\n" +
  '    return {"creationflags": CREATE_NO_WINDOW}\n';

const label = (hit) => `${hit.file}:${hit.line}:${hit.rule}`;
const hits = (files, allowlist = []) =>
  findSpawnViolations(
    Object.entries(files).map(([file, source]) => ({ file, source })),
    { allowlist },
  ).map(label);

test("bare subprocess / asyncio spawns are reported", () => {
  const file = `${APP}/api/code_routes.py`;
  const source =
    "import asyncio\nimport subprocess\n\n\ndef go() -> None:\n" +
    '    subprocess.run(["git", "status"], check=False)\n' +
    "    proc = subprocess.Popen(\n        cmd,\n        stdout=subprocess.PIPE,\n    )\n" +
    "    subprocess.check_output(cmd)\n" +
    "    await asyncio.create_subprocess_exec(*cmd)\n";
  assert.deepEqual(hits({ [file]: source }), [
    `${file}:6:${RULE.PYTHON_SPAWN}`,
    `${file}:7:${RULE.PYTHON_SPAWN}`,
    `${file}:11:${RULE.PYTHON_SPAWN}`,
    `${file}:12:${RULE.PYTHON_SPAWN}`,
  ]);
});

test("spawns through the helper pass when the package helper is verified", () => {
  const file = `${APP}/api/code_routes.py`;
  const source =
    "import subprocess\n\nfrom app.process.no_window import no_window_kwargs\n\n\n" +
    "def go() -> None:\n" +
    "    subprocess.run(cmd, check=False, **no_window_kwargs())\n" +
    "    subprocess.Popen(\n        cmd,\n        **no_window_kwargs(),\n    )\n";
  assert.deepEqual(hits({ [file]: source, [APP_HELPER]: HELPER_SOURCE }), []);
  assert.deepEqual(hits({ [file]: source }), [`${APP_HELPER}:0:${RULE.WRAPPER_UNVERIFIED}`]);
  const unflagged = HELPER_SOURCE.replaceAll("CREATE_NO_WINDOW", "FLAGS");
  assert.deepEqual(hits({ [file]: source, [APP_HELPER]: unflagged }), [
    `${APP_HELPER}:0:${RULE.WRAPPER_UNVERIFIED}`,
  ]);
});

test("the connector uses its own helper, not the sidecar one", () => {
  const file = `${CONNECTOR}/lark_supervisor.py`;
  const source =
    "import asyncio\n\nfrom connector_app.no_window import no_window_kwargs\n\n\n" +
    "async def spawn() -> None:\n" +
    "    await asyncio.create_subprocess_exec(*command, **no_window_kwargs())\n";
  assert.deepEqual(hits({ [file]: source, [CONNECTOR_HELPER]: HELPER_SOURCE }), []);
  assert.deepEqual(hits({ [file]: source, [APP_HELPER]: HELPER_SOURCE }), [
    `${CONNECTOR_HELPER}:0:${RULE.WRAPPER_UNVERIFIED}`,
  ]);
});

test("explicit CREATE_NO_WINDOW flags or a SW_HIDE startupinfo also pass", () => {
  const file = "plugin/com.stabledge.index-tts/payload/resources/companion/api.py";
  const flagged =
    'import subprocess\n\n_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)\n' +
    "subprocess.run(cmd, check=True, creationflags=_CREATE_NO_WINDOW)\n" +
    "subprocess.run(cmd, creationflags=subprocess.CREATE_NO_WINDOW | 0)\n";
  assert.deepEqual(hits({ [file]: flagged }), []);
  const other =
    "import subprocess\nsubprocess.run(cmd, creationflags=subprocess.CREATE_NEW_GROUP)\n";
  assert.deepEqual(hits({ [file]: other }), [`${file}:2:${RULE.PYTHON_SPAWN}`]);
  const startup =
    "import subprocess\ninfo = subprocess.STARTUPINFO()\ninfo.wShowWindow = SW_HIDE\n" +
    "subprocess.run(cmd, startupinfo=info)\n";
  assert.deepEqual(hits({ [file]: startup }), []);
  const shown = startup.replace("SW_HIDE", "SW_SHOW");
  assert.deepEqual(hits({ [file]: shown }), [`${file}:4:${RULE.PYTHON_SPAWN}`]);
});

test("aliases and from-imports are followed; asyncio.run is not a spawn", () => {
  const file = `${APP}/tools/x.py`;
  const source =
    "import subprocess as sp\nfrom subprocess import check_call as cc\n" +
    "from asyncio import subprocess as asp\nimport asyncio\n\n" +
    "sp.run(cmd)\ncc(cmd)\nasp.create_subprocess_shell(cmd)\nasyncio.run(main())\n" +
    "def run(cmd):\n    return cmd\nrun(cmd)\n";
  assert.deepEqual(hits({ [file]: source }), [
    `${file}:6:${RULE.PYTHON_SPAWN}`,
    `${file}:7:${RULE.PYTHON_SPAWN}`,
    `${file}:8:${RULE.PYTHON_SPAWN}`,
  ]);
});

test("os.system / os.popen cannot hide a window and are always reported", () => {
  const file = `${CONNECTOR}/providers/x.py`;
  const source = 'import os\nos.system("cls")\nfrom os import popen\npopen("dir")\n';
  assert.deepEqual(hits({ [file]: source }), [
    `${file}:2:${RULE.PYTHON_SHELL_API}`,
    `${file}:4:${RULE.PYTHON_SHELL_API}`,
  ]);
});

test("comments, strings and docstrings are not call sites", () => {
  const file = `${APP}/agent/x.py`;
  const source =
    '"""Runs subprocess.run(cmd) in a docstring."""\nimport subprocess\n' +
    '# subprocess.Popen(cmd)\nTEXT = \'subprocess.run(x)\'\nRAW = r"subprocess.call(\\"x\\")"\n' +
    "DOC = '''\nsubprocess.run(y)\n'''\n";
  assert.deepEqual(hits({ [file]: source }), []);
  const masked = maskPython(source);
  assert.equal(masked.length, source.length);
  assert.equal(masked.split("\n").length, source.split("\n").length);
});

test("tests, build scripts and files outside the runtime roots are not scanned", () => {
  const bare = "import subprocess\nsubprocess.run(cmd)\n";
  assert.deepEqual(
    hits({
      [`${APP}/api/test_code_routes.py`]: bare,
      [`${CONNECTOR}/conftest.py`]: bare,
      [`${APP}/office_docx/testdata/make.py`]: bare,
      "plugin/com.stabledge.fun-asr/tests/test_companion_audio.py": bare,
      "python/build.py": bare,
      "python/scripts/profile_importtime.py": bare,
    }),
    [],
  );
});

test("a python allowlist entry exempts its site and goes stale when the site is gone", () => {
  const file = `${APP}/tools/open_terminal.py`;
  const source =
    "import subprocess\n\n\ndef open_terminal() -> None:\n" +
    '    subprocess.Popen(["wt.exe"])\n    subprocess.run(cmd)\n';
  const allow = [
    {
      lang: "python",
      file,
      function: "open_terminal",
      match: 'subprocess.Popen(["wt.exe"])',
      scope: "site",
      reason: "user asked for an external terminal",
    },
  ];
  assert.deepEqual(hits({ [file]: source }, allow), [`${file}:6:${RULE.PYTHON_SPAWN}`]);
  const moved = source.replace("def open_terminal", "def launch");
  assert.deepEqual(hits({ [file]: moved }, allow), [
    `${file}:6:${RULE.PYTHON_SPAWN}`,
    `${file}:0:${RULE.EXEMPTION_STALE}`,
  ]);
});
