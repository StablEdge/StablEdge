import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearAccountScopeToken,
  installAccountScopeToken,
  resetAccountScopeForTest,
} from "./accountScope";
import {
  clearCurrentAccountScopedStorage,
  createScopedPersistStorage,
  onScopedStorageChange,
  scopedLocalStorage,
} from "./scopedStorage";
import { loadSelectedCompany, saveSelectedCompany } from "../stores/selectedCompany";

const values = new Map<string, string>();
const storage: Storage = {
  get length() {
    return values.size;
  },
  clear: () => values.clear(),
  getItem: (key) => values.get(key) ?? null,
  key: (index) => [...values.keys()][index] ?? null,
  removeItem: (key) => {
    values.delete(key);
  },
  setItem: (key, value) => {
    values.set(key, value);
  },
};

beforeEach(() => {
  values.clear();
  resetAccountScopeForTest();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
});

afterEach(() => {
  clearAccountScopeToken();
  Reflect.deleteProperty(globalThis, "localStorage");
});

describe("scoped localStorage", () => {
  it("keeps the same persisted store key isolated across accounts", () => {
    installAccountScopeToken({
      authTenantId: "company-a",
      principalKey: "p2_user_a",
      storageTenantKey: "company-a",
      storageUserKey: "p2_user_a",
      generation: 1,
    });
    scopedLocalStorage.setItem("model-store", "account-a");

    installAccountScopeToken({
      authTenantId: "company-b",
      principalKey: "p2_user_b",
      storageTenantKey: "company-b",
      storageUserKey: "p2_user_b",
      generation: 2,
    });
    expect(scopedLocalStorage.getItem("model-store")).toBeNull();
    scopedLocalStorage.setItem("model-store", "account-b");

    installAccountScopeToken({
      authTenantId: "company-a",
      principalKey: "p2_user_a",
      storageTenantKey: "company-a",
      storageUserKey: "p2_user_a",
      generation: 3,
    });
    expect(scopedLocalStorage.getItem("model-store")).toBe("account-a");
  });

  it("keeps dynamic business preferences isolated across accounts", () => {
    installAccountScopeToken({
      authTenantId: "company-a",
      principalKey: "p2_user_a",
      storageTenantKey: "company-a",
      storageUserKey: "p2_user_a",
      generation: 1,
    });
    saveSelectedCompany({
      userUuid: "user-a",
      companyUuid: "company-a",
      companyUserUuid: "member-a",
    });

    installAccountScopeToken({
      authTenantId: "company-b",
      principalKey: "p2_user_b",
      storageTenantKey: "company-b",
      storageUserKey: "p2_user_b",
      generation: 2,
    });
    expect(loadSelectedCompany()).toBeNull();
  });

  it("reset cleanup removes only the captured account prefix", () => {
    const accountA = {
      authTenantId: "company-a",
      principalKey: "p2_user_a",
      storageTenantKey: "company-a",
      storageUserKey: "p2_user_a",
      generation: 1,
    };
    installAccountScopeToken(accountA);
    scopedLocalStorage.setItem("model-store", "account-a");
    values.set("scope:company-b:p2_user_b:model-store", "account-b");
    values.set("theme", "dark");

    expect(clearCurrentAccountScopedStorage(accountA)).toBe(1);
    expect(values.get("scope:company-a:p2_user_a:model-store")).toBeUndefined();
    expect(values.get("scope:company-b:p2_user_b:model-store")).toBe("account-b");
    expect(values.get("theme")).toBe("dark");
  });
});

describe("scoped persist storage", () => {
  const accountA = {
    authTenantId: "company-a",
    principalKey: "p2_user_a",
    storageTenantKey: "company-a",
    storageUserKey: "p2_user_a",
    generation: 1,
  };
  const keyA = "scope:company-a:p2_user_a:model-store";

  it("never overwrites an account's saved state before reading it", () => {
    const persist = createScopedPersistStorage();
    values.set(keyA, "saved");
    clearAccountScopeToken();
    expect(persist.getItem("model-store")).toBeNull();

    installAccountScopeToken(accountA);
    persist.setItem("model-store", "blank-initial-state");
    expect(values.get(keyA)).toBe("saved");
    expect(persist.isHydrated("model-store")).toBe(false);

    expect(persist.getItem("model-store")).toBe("saved");
    persist.setItem("model-store", "edited");
    expect(values.get(keyA)).toBe("edited");
  });

  it("stops writing after a memory reset until the next read", () => {
    const persist = createScopedPersistStorage();
    installAccountScopeToken(accountA);
    persist.getItem("model-store");
    persist.setItem("model-store", "edited");

    persist.forgetHydration();
    persist.setItem("model-store", "reset-initial-state");
    expect(values.get(keyA)).toBe("edited");
  });

  it("notifies when another window rewrote the same account's key", () => {
    const listeners: Array<(event: StorageEvent) => void> = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        addEventListener: (_: string, fn: (event: StorageEvent) => void) => listeners.push(fn),
        removeEventListener: () => {},
      },
    });
    installAccountScopeToken(accountA);
    let calls = 0;
    onScopedStorageChange("model-store", () => (calls += 1));
    listeners.forEach((fn) => fn({ key: keyA } as StorageEvent));
    listeners.forEach((fn) => fn({ key: "scope:company-b:p2_user_b:model-store" } as StorageEvent));
    expect(calls).toBe(1);
    Reflect.deleteProperty(globalThis, "window");
  });
});
