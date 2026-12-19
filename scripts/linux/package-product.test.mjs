import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { FORBIDDEN_RELEASE_LITERALS } from "../release-literals.mjs";
import { pairsByKind } from "./check-coexist.mjs";
import { LINUX_PRODUCT, linuxProduct } from "./linux-product.mjs";
import { ENTRY_TYPE } from "./package-constants.mjs";
import {
  coexistFailures,
  conflictDeclared,
  forbiddenDistFailures,
  forbiddenDistIn,
  programLiteralFailures,
  programLiteralRules,
  sharedPaths,
  updaterKeyId,
  updaterKeyNeedles,
} from "./package-product.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ME = linuxProduct(LINUX_PRODUCT.ME);
const OFFICIAL = linuxProduct(LINUX_PRODUCT.OFFICIAL);
const FORBIDDEN = ME.forbiddenPythonDists;
const SITE = "/usr/lib/stabledge-me/python/lib/python3.12/site-packages";
/** minisign 公钥的测试件：第一行注释里写着它自己的密钥编号。 */
const PUBKEY_FIXTURE = "src-tauri/update-helper/tests/fixtures/pubkey-a.txt";
const KEY_ID_IN_COMMENT = /public key: ([0-9A-F]{16})/;

const file = (entryPath) => ({ path: entryPath, type: ENTRY_TYPE.FILE });
const dir = (entryPath) => ({ path: entryPath, type: ENTRY_TYPE.DIR });
const link = (entryPath) => ({ path: entryPath, type: ENTRY_TYPE.LINK });

test("Me 禁 lang 系三个库：包目录、dist-info、单文件模块都认，大小写和 - _ . 不分", () => {
  assert.deepEqual(FORBIDDEN, ["langgraph", "langchain", "langsmith"]);
  assert.equal(forbiddenDistIn(`${SITE}/langgraph/graph.py`, FORBIDDEN), "langgraph");
  assert.equal(forbiddenDistIn(`${SITE}/langchain_core/__init__.py`, FORBIDDEN), "langchain");
  assert.equal(
    forbiddenDistIn(`${SITE}/langchain-0.3.1.dist-info/METADATA`, FORBIDDEN),
    "langchain",
  );
  assert.equal(forbiddenDistIn(`${SITE}/LangSmith.py`, FORBIDDEN), "langsmith");
  assert.equal(forbiddenDistIn(`${SITE}/LangChain.Core/x.py`, FORBIDDEN), "langchain");
  assert.equal(forbiddenDistIn(`${SITE}/language_tags/__init__.py`, FORBIDDEN), null);
  assert.equal(forbiddenDistIn(`${SITE}/openai/__init__.py`, FORBIDDEN), null);
});

test("禁用库按名字归并报错；官方版不查", () => {
  const entries = [
    file(`${SITE}/langgraph/a.py`),
    file(`${SITE}/langgraph/b.py`),
    file(`${SITE}/langsmith/c.py`),
    file(`${SITE}/httpx/d.py`),
  ];
  const failures = forbiddenDistFailures(entries, FORBIDDEN);
  assert.equal(failures.length, 2);
  assert.match(failures[0], /langgraph.*a\.py.*b\.py/);
  assert.match(failures[1], /langsmith/);
  assert.deepEqual(forbiddenDistFailures(entries, OFFICIAL.forbiddenPythonDists), []);
  assert.deepEqual(forbiddenDistFailures(entries, undefined), []);
});

test("并存检查只比文件和软链，目录大家共用不算", () => {
  const a = [dir("/usr/bin"), file("/usr/bin/stabledge-desktop"), link("/usr/bin/shared")];
  const b = [dir("/usr/bin"), file("/usr/bin/stabledge-me-desktop"), link("/usr/bin/shared")];
  assert.deepEqual(sharedPaths(a, b), ["/usr/bin/shared"]);
  const failures = coexistFailures(a, b, "a.deb", "b.deb");
  assert.equal(failures.length, 1);
  assert.match(failures[0], /a\.deb 和 b\.deb 有 1 个相同的文件.*\/usr\/bin\/shared/);
  assert.deepEqual(coexistFailures(a.slice(0, 2), b.slice(0, 2), "a", "b"), []);
});

test("并存检查：只有声明了互斥的一对不比（同一形态的纯终端包和图形包），哪边声明都算", () => {
  const pkg = (name, conflicts = []) => ({ name, conflicts });
  const meTui = pkg("stabledge-me-tui", ["stabledge-me"]);
  const tui = pkg("stabledge-tui", ["stabledge"]);
  assert.equal(conflictDeclared(meTui, pkg("stabledge-me")), true);
  assert.equal(conflictDeclared(pkg("stabledge-me"), meTui), true);
  assert.equal(conflictDeclared(tui, pkg("stabledge")), true);
  for (const other of [pkg("stabledge"), tui]) {
    assert.equal(conflictDeclared(meTui, other), false, other.name);
  }
  assert.equal(conflictDeclared(pkg("stabledge"), pkg("stabledge-me")), false);
});

test("并存检查只把同一种包两两配对", () => {
  assert.deepEqual(pairsByKind(["a.deb", "b.rpm", "c.deb", "d.rpm", "e.deb"]), [
    ["a.deb", "c.deb"],
    ["a.deb", "e.deb"],
    ["b.rpm", "d.rpm"],
    ["c.deb", "e.deb"],
  ]);
});

test("更新公钥的密钥编号和 minisign 注释里写的一样；认不出给 null", () => {
  const pubkey = fs.readFileSync(path.join(REPO_ROOT, PUBKEY_FIXTURE), "utf8");
  const comment = Buffer.from(pubkey.trim(), "base64").toString("utf8");
  assert.equal(updaterKeyId(pubkey), KEY_ID_IN_COMMENT.exec(comment)[1]);
  assert.equal(updaterKeyId("not a key"), null);
});

test("禁用公钥在程序里的样子：编号本身，和 tauri 配置里那串 base64 的开头", () => {
  const pubkey = fs.readFileSync(path.join(REPO_ROOT, PUBKEY_FIXTURE), "utf8").trim();
  const keyId = updaterKeyId(pubkey);
  const [plain, encoded] = updaterKeyNeedles(keyId);
  assert.equal(plain, keyId);
  assert.ok(pubkey.startsWith(encoded), encoded);
  // 只取凑整 3 字节的前缀，不带会随后文变的最后一组。
  assert.equal(encoded.length % 4, 0);
  assert.notEqual(updaterKeyNeedles("0000000000000000")[1], encoded);
});

test("纯终端包程序的字面量规则：Me 要有自己的标识、不许有官方的标识、站点和公钥；地址明文所有形态都查", () => {
  const me = programLiteralRules(ME);
  assert.deepEqual(me.required, ["com.stabledge.me"]);
  for (const literal of ["com.agent-desktop.app", "stabledge.com", "4B9F8ABB30261808"]) {
    assert.ok(me.forbidden.includes(literal), literal);
  }
  for (const literal of FORBIDDEN_RELEASE_LITERALS) assert.ok(me.forbidden.includes(literal));
  assert.deepEqual(me.allowed, ["https://relay.stabledge.com", "com.stabledge.companion"]);
  const official = programLiteralRules(OFFICIAL);
  assert.deepEqual(official, {
    required: [],
    forbidden: [...FORBIDDEN_RELEASE_LITERALS],
    allowed: [],
  });
});

test("纯终端包程序的字面量：缺的、多的各报一项，宽字符串也认", () => {
  const rules = { required: ["com.stabledge.me"], forbidden: ["com.agent-desktop.app"] };
  const good = Buffer.concat([Buffer.from("\0x"), Buffer.from("com.stabledge.me", "utf16le")]);
  assert.deepEqual(programLiteralFailures("/usr/bin/p", good, rules), []);
  const bad = Buffer.from("com.agent-desktop.app");
  const failures = programLiteralFailures("/usr/bin/p", bad, rules);
  assert.equal(failures.length, 2);
  assert.match(failures[0], /^\/usr\/bin\/p 里没有 com\.stabledge\.me/);
  assert.match(failures[1], /^\/usr\/bin\/p 里有不许出现的 com\.agent-desktop\.app$/);
});

const SITE_RULES = {
  required: [],
  forbidden: ["stabledge.com"],
  allowed: ["https://relay.stabledge.com", "com.stabledge.companion"],
};
const siteFailures = (text, encoding) =>
  programLiteralFailures("/usr/bin/h", Buffer.from(`\0${text}\0`, encoding), SITE_RULES);

test("官方站点按子串拦；relay 整串、它的 16 字节拆块、APNs topic 放行（latin1 和 UTF-16LE）", () => {
  for (const encoding of ["latin1", "utf16le"]) {
    for (const text of [
      "https://relay.stabledge.com",
      // p5 宿主里的样子：前后挨着别的 16 字节块。
      "mcp.secret.deletay.stabledge.com",
      "apns-topiccom.stabledge.companionapns-push-type",
    ]) {
      assert.deepEqual(siteFailures(text, encoding), [], `${encoding} ${text}`);
    }
  }
});

test("官方站点的其他写法照拦：下载页、裸域名、别的子域；放行的整串旁边再有一处也拦（latin1 和 UTF-16LE）", () => {
  for (const encoding of ["latin1", "utf16le"]) {
    for (const text of [
      "https://stabledge.com/download",
      '"stabledge.com"',
      // 别的子域用 dl：export/me-endpoints.json 里登记的仅测试反例（导出门禁不许白名单外的自家主机名进导出树）。
      "https://dl.stabledge.com",
      "https://relay.stabledge.com and www.stabledge.com",
    ]) {
      assert.deepEqual(
        siteFailures(text, encoding),
        ["/usr/bin/h 里有不许出现的 stabledge.com"],
        `${encoding} ${text}`,
      );
    }
  }
});

test("放行的代价：主机名以 ay、lay、elay 结尾的 xxx.stabledge.com 和 relay 的 16 字节拆块一样，会被放过", () => {
  for (const text of ["gateway.stabledge.com", "overlay.stabledge.com", "xrelay.stabledge.com"]) {
    assert.deepEqual(siteFailures(text, "latin1"), [], text);
  }
  assert.equal(siteFailures("gatewax.stabledge.com", "latin1").length, 1);
});
