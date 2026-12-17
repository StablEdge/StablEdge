import { CMD } from "./commands";
import { invokeCmd } from "./invoke";
import { logger } from "./log";

export interface AccountScopeToken {
  authTenantId: string;
  principalKey: string;
  storageTenantKey: string;
  storageUserKey: string;
  generation: number;
}

let currentToken: AccountScopeToken | null = null;
let tokenLoad: Promise<AccountScopeToken> | null = null;
let tokenLoadTicket: object | null = null;
let scopeState: "uninitialized" | "ready" | "frozen" = "uninitialized";
const TEST_SCOPE_TOKEN: AccountScopeToken = {
  authTenantId: "test",
  principalKey: "test",
  storageTenantKey: "test",
  storageUserKey: "test",
  generation: 0,
};

export function installAccountScopeToken(token: AccountScopeToken): void {
  tokenLoadTicket = null;
  tokenLoad = null;
  currentToken = token;
  scopeState = "ready";
}

const freezeListeners = new Set<() => void>();

/**
 * 冻结（退出 / 换号）之前回调：给手里暂存着上一账号状态的模块先交出去（如对话 store 积压的通知）。
 * 回调抛错只记日志，不拦冻结。
 */
export function onAccountScopeFreeze(listener: () => void): () => void {
  freezeListeners.add(listener);
  return () => {
    freezeListeners.delete(listener);
  };
}

export function clearAccountScopeToken(): void {
  for (const listener of [...freezeListeners]) {
    try {
      listener();
    } catch (error) {
      logger.warn("[account-scope] freeze listener failed", error);
    }
  }
  currentToken = null;
  tokenLoad = null;
  tokenLoadTicket = null;
  scopeState = "frozen";
}

export function captureAccountScopeToken(): AccountScopeToken | null {
  return (
    currentToken ??
    (import.meta.env.MODE === "test" && scopeState === "uninitialized" ? TEST_SCOPE_TOKEN : null)
  );
}

/**
 * 当前有没有可用的账号作用域令牌：退出 / 换号途中（frozen）为 false。自动重读据此跳过，
 * 免得在新令牌装好前空跑出 `ACCOUNT_SCOPE_TOKEN_UNAVAILABLE`。
 */
export function hasAccountScopeToken(): boolean {
  return captureAccountScopeToken() !== null;
}

export function requireAccountScopeToken(): AccountScopeToken {
  const token = captureAccountScopeToken();
  if (!token) throw new Error("ACCOUNT_SCOPE_TOKEN_UNAVAILABLE");
  return token;
}

export function currentAccountScopeGeneration(): number {
  if (scopeState === "frozen") return -1;
  return currentToken?.generation ?? 0;
}

export function isCurrentAccountScopeGeneration(generation: number): boolean {
  return generation === currentAccountScopeGeneration();
}

export function isCurrentAccountScopeToken(token: AccountScopeToken): boolean {
  const current = captureAccountScopeToken();
  return (
    current?.generation === token.generation &&
    current.principalKey === token.principalKey &&
    current.authTenantId === token.authTenantId
  );
}

/** Initialize the cache once per process/scope. Writes never call this lazily. */
export async function initializeAccountScopeToken(): Promise<AccountScopeToken> {
  if (currentToken) return currentToken;
  if (!tokenLoad) {
    const ticket = {};
    tokenLoadTicket = ticket;
    tokenLoad = invokeCmd(CMD.AUTH_GET_SCOPE_TOKEN).then((token) => {
      if (tokenLoadTicket !== ticket || scopeState === "frozen") {
        throw new Error("SCOPE_TOKEN_LOAD_INVALIDATED");
      }
      installAccountScopeToken(token as AccountScopeToken);
      return token as AccountScopeToken;
    });
  }
  const pending = tokenLoad;
  try {
    return await pending;
  } finally {
    if (tokenLoad === pending) {
      tokenLoad = null;
      tokenLoadTicket = null;
    }
  }
}

/**
 * 启动时拉镜像这类读路径用：令牌还没装过（外壳还在取）就等它装好，已有令牌立即放行。
 * 退出 / 换号途中（frozen）不去取新令牌，直接放行，由调用方照旧撞上 `ACCOUNT_SCOPE_TOKEN_UNAVAILABLE`。
 * StablEdge Me 一启动就是已登录态，手机随行的两份镜像会抢在外壳取到令牌之前拉（Me 问题清单 3.11）。
 */
export async function whenAccountScopeReady(): Promise<void> {
  if (scopeState !== "uninitialized" || hasAccountScopeToken()) return;
  await initializeAccountScopeToken();
}

export function resetAccountScopeForTest(): void {
  currentToken = null;
  tokenLoad = null;
  tokenLoadTicket = null;
  scopeState = "uninitialized";
}
