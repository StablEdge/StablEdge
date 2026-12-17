import { logger } from "../../platform/log";
import { shouldRefreshUserToken } from "../../entities/errors";
import { loadSelectedCompany, saveSelectedCompany } from "../../stores/selectedCompany";
import { forwardResponseRevisions } from "../revisionsHeader";
import { assertRemoteServiceEnabled } from "../remoteGate";
import { extractHttpFailure, parseDabFailureResponse } from "./httpError";
import {
  ensureHostToken,
  switchHostCompany,
  tryEnsureHostToken,
  type CredentialTokenView,
} from "./hostCredentials";
import { reportIfPasswordChangedResponse } from "./passwordChanged";
import { reportIfPasswordChangeRequiredResponse } from "./passwordChangeRequired";
import { opCompanies, UserBackendError, type CompanyContext } from "./userBackend";
import { AuthManagerCore, type SessionCheck } from "./AuthManagerCore";

/** UB 的 ABAC 门禁缺企业上下文时回的信封（`{code: 403, message}`），与 DAB 的 `detail` 文本并列认。 */
const UB_ABAC_DENIED_CODE = 403;
const UB_ABAC_DENIED_MESSAGE = "missing abac context";

function isEnterpriseContextDenied(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const { detail, code, message } = body as { detail?: unknown; code?: unknown; message?: unknown };
  if (code === UB_ABAC_DENIED_CODE && message === UB_ABAC_DENIED_MESSAGE) return true;
  return (
    typeof detail === "string" &&
    (detail.includes("enterprise context required") ||
      detail.includes("enterprise context incomplete"))
  );
}

/**
 * AuthManager 的凭据获取层，现在完全委托宿主。
 *
 * 本类不再实现刷新：`refresh` 与 `switch_company` 都只发生在 Rust `CredentialBroker`。
 * 这里做的只有两件事——向宿主要一份当前有效的凭据，然后把它同步进本地镜像供
 * `headers()` 使用。
 */
export abstract class AuthManagerRefresh extends AuthManagerCore {
  /**
   * 发请求前确保本地镜像里是一份宿主认可的有效凭据。
   *
   * 与旧实现的关键差别：过期判定发生在宿主，而不是在这里用本地时钟比对 JWT `exp`。
   * 前端因此不可能"以为自己的 token 还新鲜"——那正是旧的 5 分钟余量判定在时钟偏移或
   * 宿主已换过 token 时会犯的错。
   */
  async ensureFreshToken(): Promise<void> {
    const view = await tryEnsureHostToken();
    if (view) this._adoptHostToken(view);
  }

  /**
   * 启动态会话校验，三态返回。
   *
   * 新契约没有 `/auth/me`：用 user-first token 调 `op=companies` 探测。凭据本身的续期
   * 由宿主在 `ensureHostToken` 内部完成，所以这里 401 已经意味着"续过之后仍然不认"。
   */
  async validateSession(): Promise<SessionCheck> {
    if (!this._baseUrl) {
      logger.warn("[auth] session probe skipped: no server routed");
      return "transient";
    }
    let userToken: string;
    try {
      // 探测走 userbackend，必须用 user-first token：企业 token 会被它直接拒掉。
      userToken = (await ensureHostToken({ userFirst: true })).token;
    } catch (e) {
      logger.warn("[auth] session probe has no host credential", e);
      return "invalid";
    }
    try {
      this._companies = await opCompanies(this.opCtx(userToken));
      return "valid";
    } catch (e) {
      if (!(e instanceof UserBackendError)) {
        logger.warn("[auth] session probe threw", e);
        return "transient";
      }
      if (e.isSessionCompromised || e.isRefreshRejected) return "invalid";
      if (e.code === 0 || e.httpStatus >= 500 || e.httpStatus === 0) {
        logger.warn("[auth] session probe failed", { status: e.httpStatus, code: e.code });
        return "transient";
      }
      // 宿主已经保证给出的是续过的 token，此时仍 401 说明会话确实不可用了。
      if (e.httpStatus === 401 || e.code === 401) return "invalid";
      logger.warn("[auth] session probe failed", { status: e.httpStatus, code: e.code });
      return "transient";
    }
  }

  /**
   * 切到目标企业。未指定时：上次选中的企业 → 当前企业 → 列表第一家。
   *
   * token 交换在宿主完成，因此 user token 恰好在此刻过期也不会失败。
   */
  async establishEnterprise(companies?: CompanyContext[]): Promise<CompanyContext | null> {
    if (!this._baseUrl) return null;
    const list =
      companies ?? (this._companies.length ? this._companies : await this._listCompanies());
    this._companies = list;
    if (!list.length) return null;

    const remembered = loadSelectedCompany();
    const picked =
      (this._userUuid &&
        remembered?.userUuid === this._userUuid &&
        list.find((c) => c.companyUserUuid === remembered.companyUserUuid)) ||
      list.find((c) => c.companyUserUuid === this._activeCompany?.companyUserUuid) ||
      list[0];

    return this.switchCompany(picked.companyUserUuid, picked.companyUuid);
  }

  async switchCompany(companyUserUuid: string, companyUuid?: string): Promise<CompanyContext> {
    const session = await switchHostCompany(companyUserUuid, companyUuid);
    // 宿主已换发企业 token；同步镜像，让 `agentHeaders()` 立刻带上新企业身份。
    this._adoptHostToken(await ensureHostToken());
    const resolved = await this._resolveCompany(companyUserUuid, session.companyUuid);
    this._activeCompany = resolved;
    if (this._userUuid) {
      saveSelectedCompany({
        userUuid: this._userUuid,
        companyUuid: resolved.companyUuid,
        companyUserUuid: resolved.companyUserUuid,
      });
    }
    this._onEnterpriseChanged?.(resolved);
    return resolved;
  }

  private async _listCompanies(): Promise<CompanyContext[]> {
    const view = await ensureHostToken({ userFirst: true });
    return await opCompanies(this.opCtx(view.token));
  }

  /**
   * 找出刚切进去的企业的展示信息。
   *
   * 宿主只回 `company_uuid`——它管凭据，不管企业名称、logo、成员状态。这些字段只有
   * userbackend 有，所以本地列表里没有目标企业时宁可多列一次，也不要拿空名字的占位
   * 企业去渲染侧栏。
   */
  private async _resolveCompany(
    companyUserUuid: string,
    companyUuid: string,
  ): Promise<CompanyContext> {
    const hit = () => this._companies.find((c) => c.companyUserUuid === companyUserUuid);
    let found = hit();
    if (!found) {
      try {
        this._companies = await this._listCompanies();
        found = hit();
      } catch (e) {
        logger.warn("[auth] company metadata refresh after switch failed", e);
      }
    }
    if (found) return { ...found, companyUuid };
    return {
      companyUuid,
      companyUserUuid,
      companyName: "",
      shortName: "",
      logoUrl: "",
      status: null,
      companyStatus: null,
      ownershipDepartment: null,
    };
  }

  /**
   * 401 后的单次恢复：向宿主要凭据，只有拿到**不同**的 token 才值得重试。
   *
   * 拿到同一份 token 说明这次 401 不是过期造成的，重放只会得到同样的 401，还多花一次
   * 请求。旧实现无条件 `tryRefresh()` 后重试，正是这类无效重放的来源。
   */
  async renewForRetry(): Promise<boolean> {
    const previous = this.getToken();
    const view = await tryEnsureHostToken();
    if (!view) return false;
    this._adoptHostToken(view);
    return view.token !== previous;
  }

  /** 把宿主给的凭据写进本地镜像。 */
  protected _adoptHostToken(view: CredentialTokenView) {
    if (view.companyUuid) {
      this._enterpriseAccess = view.token;
    } else {
      this._userAccess = view.token;
      this._enterpriseAccess = null;
    }
  }

  /**
   * Execute a request with automatic 401 retry and optional device-conflict detection.
   */
  async responseWithRetry(
    doRequest: () => Promise<Response>,
    isAuthPath: boolean,
    checkDeviceConflict = false,
    service: "api" | "dab" = "api",
  ): Promise<Response> {
    assertRemoteServiceEnabled(service);
    const resp = await doRequest();

    if (checkDeviceConflict && resp.status === 409) {
      this._onDeviceConflict?.();
      throw new Error("账号已在其他设备登录");
    }

    // 强制改密门禁（403 + 4223，UB 与经 DAB 转发两种信封，Q-91）：会话仍有效。上报转去改密页后照常
    // 抛错，不走下面的企业上下文重建、不 refresh、不登出。
    if (resp.status === 403 && (await reportIfPasswordChangeRequiredResponse(resp))) {
      throw await extractHttpFailure(resp);
    }

    // 个人会话（Q-305）本来就没有企业：不去补建企业上下文再重发，直接按失败处理。
    if (resp.status === 403 && !isAuthPath && !this.isPersonalSession()) {
      const denied = isEnterpriseContextDenied(
        await resp
          .clone()
          .json()
          .catch(() => null),
      );
      if (denied) {
        try {
          await this.establishEnterprise();
          const retry = await doRequest();
          if (!retry.ok) throw await extractHttpFailure(retry);
          forwardResponseRevisions(retry);
          return retry;
        } catch (e) {
          if (e instanceof Error && (e.message.startsWith("HTTP") || e.name === "DabHttpError"))
            throw e;
          logger.warn("[auth] enterprise context retry failed", e);
        }
      }
    }

    // 他处改密（401 + `data.error` / `detail.error` = PASSWORD_CHANGED，UB 与 DAB 都是）：会话已被撤销，
    // 续期只会撞 4221。上报单飞登出后照常抛错，不重试；其余 401 保持原逻辑。
    if (!isAuthPath && (await reportIfPasswordChangedResponse(resp))) {
      throw await extractHttpFailure(resp);
    }

    const dabUnauthorized =
      service === "dab" && resp.status === 401 ? await parseDabFailureResponse(resp) : null;
    const mayRefresh =
      service !== "dab" || shouldRefreshUserToken(resp.status, dabUnauthorized?.detail ?? null);
    if (resp.status === 401 && !isAuthPath && mayRefresh) {
      if (await this.renewForRetry()) {
        const retry = await doRequest();
        if (!retry.ok) throw await extractHttpFailure(retry);
        forwardResponseRevisions(retry);
        return retry;
      }
    }

    if (!resp.ok) throw await extractHttpFailure(resp);
    // UB / DAB 成功响应的版本号头是宿主统一同步的提示来源（额度、DAB 非流式等都经过这里）。
    forwardResponseRevisions(resp);
    return resp;
  }

  async requestWithRetry<T>(
    doRequest: () => Promise<Response>,
    isAuthPath: boolean,
    service: "api" | "dab" = "api",
  ): Promise<T> {
    const resp = await this.responseWithRetry(doRequest, isAuthPath, true, service);
    return resp.json();
  }

  async voidRequestWithRetry(
    doRequest: () => Promise<Response>,
    isAuthPath: boolean,
  ): Promise<void> {
    await this.responseWithRetry(doRequest, isAuthPath);
  }
}
