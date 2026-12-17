// @vitest-environment jsdom
/** 标注发送偏好按账号记住：重启（内存清空后重读）与登出再登录之后都应保留。 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearAccountScopeToken,
  installAccountScopeToken,
  resetAccountScopeForTest,
  type AccountScopeToken,
} from "../../../platform/accountScope";
import { scopedPersistStorage } from "../../../platform/scopedStorage";
import { useAnnotationSendStore } from "./annotationSendStore";

const DEFAULTS = { mode: "send", scope: "all", pendingOnly: true } as const;

function token(principalKey: string, generation: number): AccountScopeToken {
  return {
    authTenantId: "tenant",
    principalKey,
    storageTenantKey: "tenant",
    storageUserKey: principalKey,
    generation,
  };
}

async function restart(scope: AccountScopeToken) {
  scopedPersistStorage.forgetHydration();
  useAnnotationSendStore.setState(DEFAULTS);
  installAccountScopeToken(scope);
  await useAnnotationSendStore.persist.rehydrate();
}

function prefs() {
  const { mode, scope, pendingOnly } = useAnnotationSendStore.getState();
  return { mode, scope, pendingOnly };
}

describe("annotationSendStore 持久化", () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    resetAccountScopeForTest();
  });
  afterEach(() => {
    resetAccountScopeForTest();
  });

  it("改过的发送方式 / 范围 / 只发待回复在重启后保留", async () => {
    await restart(token("user-a", 1));
    const store = useAnnotationSendStore.getState();
    store.setMode("reference");
    store.setScope("pick");
    store.setPendingOnly(false);

    await restart(token("user-a", 1));
    expect(prefs()).toEqual({ mode: "reference", scope: "pick", pendingOnly: false });
  });

  it("登出换账号看到的是默认值，登回原账号恢复原来的设置", async () => {
    await restart(token("user-a", 1));
    useAnnotationSendStore.getState().setMode("reference");

    clearAccountScopeToken();
    await restart(token("user-b", 2));
    expect(prefs()).toEqual(DEFAULTS);

    clearAccountScopeToken();
    await restart(token("user-a", 3));
    expect(prefs().mode).toBe("reference");
  });
});
