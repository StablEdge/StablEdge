// Me 终端版端到端自检的纯函数和假服务、桥客户端（不起真宿主；真宿主那一段由 check:tui-dist:me 跑）。
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { sanitizedEnv } from "./check-me-tui-e2e.mjs";
import { checkMeUpdateHost } from "./check-me-update-host.mjs";
import {
  BridgeClient,
  BridgeError,
  bridgeFileIn,
  clientProtocolVersion,
  readBridgeFile,
  servesMeTerminal,
} from "./me-tui-e2e-bridge.mjs";
import {
  catalogKeyOf,
  COMPLETIONS_TYPE,
  pickCustomOpenAI,
  untrustedOrigin,
} from "./me-tui-e2e-config.mjs";
import { FAKE_MODEL, FAKE_REPLY, sawChatCall, startFakeOpenAI } from "./me-tui-e2e-fake.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Me 宿主只带发行页，拒绝夹带团队下载页或误扫其他文件", () => {
  const me = fs.readFileSync(path.join(REPO, "src/api/meUpdateUrls.ts"));
  const team = fs.readFileSync(path.join(REPO, "src/api/updatePolicyConstants.ts"), "utf8");
  checkMeUpdateHost(me);
  for (const encoding of ["utf8", "utf16le"]) {
    const mixed = Buffer.concat([me, Buffer.from(team, encoding)]);
    assert.throws(() => checkMeUpdateHost(mixed), /团队版下载页/);
  }
  assert.throws(() => checkMeUpdateHost(Buffer.alloc(0)), /未找到 Me 发行页/);
});

test("假服务：列模型、非流式和流式对话都回固定回复，并记下 Key 和模型", async () => {
  const fake = await startFakeOpenAI();
  try {
    const auth = { authorization: "Bearer sk-x", "content-type": "application/json" };
    const models = await (await fetch(`${fake.baseUrl}/models`, { headers: auth })).json();
    assert.deepEqual(
      models.data.map((m) => m.id),
      [FAKE_MODEL],
    );
    const body = (stream) => JSON.stringify({ model: FAKE_MODEL, stream, messages: [] });
    const url = `${fake.baseUrl}/chat/completions`;
    const plain = await (
      await fetch(url, { method: "POST", headers: auth, body: body(false) })
    ).json();
    assert.equal(plain.choices[0].message.content, FAKE_REPLY);
    const sse = await (
      await fetch(url, { method: "POST", headers: auth, body: body(true) })
    ).text();
    assert.match(sse, new RegExp(FAKE_REPLY));
    assert.match(sse, /data: \[DONE\]/);
    const missing = await fetch(`${fake.origin}/nope`);
    assert.equal(missing.status, 404);
    assert.equal(sawChatCall(fake.requests, "sk-x"), true);
    assert.equal(sawChatCall(fake.requests, "sk-other"), false);
    assert.ok(fake.requests.some((r) => r.path === "/nope"));
  } finally {
    await fake.close();
  }
});

test("预设：只挑自定义分组里 Chat Completions 的接入方式", () => {
  const presets = [
    { id: "deepseek", group: "cloud", connections: [{ id: "a", type: COMPLETIONS_TYPE }] },
    {
      id: "custom",
      group: "custom",
      connections: [
        { id: "anthropic", type: "general_messages" },
        { id: "openai", type: COMPLETIONS_TYPE },
      ],
    },
  ];
  const pick = pickCustomOpenAI(presets);
  assert.equal(pick.preset.id, "custom");
  assert.equal(pick.connection.id, "openai");
  assert.equal(pickCustomOpenAI(presets.slice(0, 1)), null);
  assert.equal(pickCustomOpenAI(undefined), null);
});

test("模型目录里按模型名找 key，只有一项时就是它", () => {
  assert.equal(
    catalogKeyOf([{ key: "x" }, { key: `se-e2e/${FAKE_MODEL}` }]),
    `se-e2e/${FAKE_MODEL}`,
  );
  assert.equal(catalogKeyOf([{ key: "only" }]), "only");
  assert.equal(catalogKeyOf([{ key: "a" }, { key: "b" }]), null);
  assert.equal(catalogKeyOf(null), null);
});

test("拉列表要先确认地址时取核心给的地址", () => {
  const origin = "http://127.0.0.1:1";
  assert.equal(
    untrustedOrigin({ ok: false, error: { code: "ORIGIN_NOT_TRUSTED", detail: { origin } } }),
    origin,
  );
  assert.equal(untrustedOrigin({ ok: false, error: { code: "PROVIDER_AUTH_FAILED" } }), null);
  assert.equal(untrustedOrigin({ ok: true, models: [] }), null);
});

test("够当 Me 终端版宿主：不要登录并且列了 me.models（同 handshake::serves_me_terminal）", () => {
  const hello = (login, caps) => ({
    flavor: { caps: { account_login: login } },
    host: { capabilities: caps },
  });
  assert.equal(servesMeTerminal(hello(false, ["x", "me.models"])), true);
  assert.equal(servesMeTerminal(hello(false, ["x"])), false);
  assert.equal(servesMeTerminal(hello(true, ["me.models"])), false);
  assert.equal(servesMeTerminal({}), false);
});

test("桥文件：版本对、有端口才认；协议版本从 tui/src/protocol.rs 读", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "se-e2e-bridge-test-"));
  try {
    const file = bridgeFileIn(dir, "StablEdge Me");
    assert.equal(readBridgeFile(file), null);
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify({ version: 1, port: 5, token: "t" }));
    assert.equal(readBridgeFile(file).port, 5);
    fs.writeFileSync(file, JSON.stringify({ version: 2, port: 5, token: "t" }));
    assert.equal(readBridgeFile(file), null);
    fs.writeFileSync(file, "{");
    assert.equal(readBridgeFile(file), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.match(clientProtocolVersion(REPO), /^\d+\.\d+\.\d+$/);
});

test("桥客户端：按 id 配应答、跳过推送、错误帧抛 BridgeError", async () => {
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const request = JSON.parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
        socket.write(`${JSON.stringify({ event: "me_core_status", data: {} })}\n`);
        const reply =
          request.method === "bad"
            ? { id: request.id, error: { code: "NOPE", message: "no" } }
            : { id: request.id, result: { method: request.method, params: request.params } };
        socket.write(`${JSON.stringify(reply)}\n`);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = await BridgeClient.connect(server.address().port);
  try {
    const hello = await client.hello("tok", "1.7.0");
    assert.deepEqual(hello.params, { token: "tok", client_protocol_version: "1.7.0" });
    assert.equal((await client.call("me.status")).method, "me.status");
    await assert.rejects(
      client.call("bad"),
      (error) => error instanceof BridgeError && error.code === "NOPE",
    );
  } finally {
    client.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("子进程环境去掉本机调试变量", () => {
  const env = sanitizedEnv({
    PATH: "p",
    STABLEDGE_TUI_HOST: "x",
    stabledge_e2e_data_dir: "y",
    STABLEDGE_DEV_X: "z",
  });
  assert.deepEqual(env, { PATH: "p" });
});
