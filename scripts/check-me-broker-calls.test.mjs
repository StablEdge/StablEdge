import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  brokerCallFailures,
  credentialCallScan,
  hostCredentialCallFailures,
  leaseRouteFailures,
  terminalClientFailures,
} from "./check-me-broker-calls.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("当前源码三端的凭据调用点全部已登记", () => {
  assert.deepEqual(credentialCallScan(ROOT), []);
});

test("前端：发送预检去掉能力位判断会失败（P-006）", () => {
  const failures = hostCredentialCallFailures({
    "api/agent/startAgentStream.ts": "await ensureHostToken({ minimumTtlSeconds: 120 });",
  });
  assert.ok(
    failures.some((f) => f.includes("startAgentStream.ts") && f.includes("BUILD_CAPS.DAB_GATEWAY")),
  );
});

test("前端：新增未登记的凭据调用点会失败，测试与门面不算", () => {
  const failures = hostCredentialCallFailures({
    "features/x/y.ts": "await invokeCmd(CMD.CREDENTIAL_TOKEN_ENSURE, {});",
    "features/x/y.test.ts": "await ensureHostToken();",
    "api/auth/hostCredentials.ts": "export async function ensureHostToken() {}",
  });
  assert.ok(failures.some((f) => f.includes("features/x/y.ts") && f.includes("未登记")));
  assert.ok(!failures.some((f) => f.includes("y.test.ts") || f.includes("hostCredentials.ts")));
});

test("Python：租约路由只许在判过 Me 的登记文件里用", () => {
  const failures = leaseRouteFailures({
    "app/credentials/provider.py": "url = base + _ROUTE_CREDENTIAL_LEASE",
    "app/other/client.py": "post(_ROUTE_CREDENTIAL_LEASE)",
  });
  assert.ok(failures.some((f) => f.includes("provider.py") && f.includes("is_me_build()")));
  assert.ok(failures.some((f) => f.includes("app/other/client.py") && f.includes("未登记")));
});

test("导出树：不报已不调的登记，未登记的新调用点照报", () => {
  const files = { "new_feature/client.rs": "let l = broker.ensure_lease(req).await?;" };
  const inRepo = brokerCallFailures(files);
  const exported = brokerCallFailures(files, { exported: true });
  assert.ok(inRepo.some((f) => f.includes("请删掉这条")));
  assert.ok(!exported.some((f) => f.includes("请删掉这条")));
  assert.ok(exported.some((f) => f.includes("new_feature/client.rs") && f.includes("未登记")));
});

test("新增未登记的调用点会失败", () => {
  const failures = brokerCallFailures({
    "new_feature/client.rs": "let l = broker.ensure_lease(req).await?;",
  });
  assert.ok(failures.some((f) => f.includes("new_feature/client.rs") && f.includes("未登记")));
});

test("用模型的路径去掉能力位判断会失败", () => {
  const failures = brokerCallFailures({
    "commands/agent/credentials.rs":
      "state.credential_broker.ensure_lease(LeaseRequest::default())",
  });
  assert.ok(
    failures.some(
      (f) => f.includes("commands/agent/credentials.rs") && f.includes("caps::DAB_GATEWAY"),
    ),
  );
});

test("注释与测试文件里的调用不算", () => {
  const failures = brokerCallFailures({
    "x/y.rs": "// broker.ensure_lease(req)\nfn a() {}",
    "x/y_tests.rs": "broker.ensure_lease(req)",
  });
  assert.ok(!failures.some((f) => f.includes("x/y")));
});

test("终端客户端与 Me 的 npm 启动器不许写 UB / DAB 接口路径和服务器表", () => {
  const failures = terminalClientFailures({
    "tui/src/a.rs": 'const P: &str = "/api/v1/desktop/updates/artifact";',
    "tui/src/b.rs": "/// 宿主问 /api/v1/desktop/updates/policy\nfn b() {}",
    "tui/src/b_tests.rs": 'const P: &str = "/api/v2/x";',
    "npm/stabledge-me/lib/c.mjs": 'import t from "./servers.generated.json";',
    "npm/stabledge-me/lib/c.test.mjs": 'const u = "/api/v1/x";',
  });
  assert.equal(failures.length, 2);
  assert.ok(failures[0].startsWith("tui/src/a.rs：") && failures[0].includes("接口路径"));
  assert.ok(
    failures[1].startsWith("npm/stabledge-me/lib/c.mjs：") && failures[1].includes("服务器表"),
  );
});
