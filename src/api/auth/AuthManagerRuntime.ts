import { EVENT } from "../../platform/events";
import { listenHostEvent, listenUiEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { onSidecarHttpError } from "../../platform/sidecarErrorObserver";
import { clearLegacyLocalStorage } from "../../stores/authPersistence";
import { clearSelectedCompany } from "../../stores/selectedCompany";
import { AuthManagerRefresh } from "./AuthManagerRefresh";
import {
  parseSessionEndReason,
  PASSWORD_CHANGED_SOURCE,
  reportPasswordChanged,
  SESSION_END_REASON,
} from "./passwordChanged";
import {
  PASSWORD_CHANGE_REQUIRED_SOURCE,
  reportIfPasswordChangeRequiredCode,
  reportPasswordChangeCleared,
  reportPasswordChangeRequired,
} from "./passwordChangeRequired";

/**
 * AuthManager 的运行时层：跨窗口事件同步。
 *
 * # 这里曾经有什么，为什么删了
 *
 * 旧实现在这一层跑一个 proactive refresh 定时器，并在每次 token 变化后向 Sidecar 推
 * 一份凭据副本（`_pushToSidecar`，且错误被静默吞掉）。两者共同制造了"三方各持一份
 * token 且可能不一致"的状态——流式偶发 401 的直接来源。
 *
 * 现在续期与分发都在 Rust `CredentialBroker`：它在签发租约时同步完成刷新，Sidecar 每
 * 次访问 DAB 前自己申请。前端不需要定时器，也没有可推的东西。
 */
export class AuthManagerRuntime extends AuthManagerRefresh {
  private _unlistenToken: (() => void) | null = null;
  private _unlistenLogout: (() => void) | null = null;
  private _unlistenInvalidated: (() => void) | null = null;
  private _unlistenPasswordChange: Array<() => void> = [];

  constructor() {
    super();
    // 监听必须在 super() 之后注册：useDefineForClassFields 下本类字段初始化器此时才跑完，
    // 基类构造里注册会写到未定义字段上（3f970d24f 的启动 TypeError）。方法设为 private，不给子类覆写。
    // 启动态不从任何本地存储读 token：会话恢复由 authStore.tryRestoreSession 走宿主。
    this._setupEventListeners();
  }

  private _setupEventListeners() {
    listenUiEvent(EVENT.UI.AUTH_TOKEN_UPDATED, () => {
      // 事件只当作"宿主凭据变了"的通知，payload 里的 token 一概不采信：广播方无法告诉
      // 接收方那是 user token 还是企业 token，猜错就会把 user token 写进企业槽位，之后
      // 每一次 DAB 请求都带错身份。直接问宿主要，它会连同企业上下文一起给出。
      void this.ensureFreshToken();
    })
      .then((fn) => {
        this._unlistenToken = fn;
      })
      .catch(() => {});

    listenUiEvent(EVENT.UI.AUTH_LOGOUT, (event) => {
      if (!this._userAccess && !this._enterpriseAccess) return;
      this._clearMirror();
      clearLegacyLocalStorage();
      clearSelectedCompany();
      this._notifySessionEnded(parseSessionEndReason(event.payload?.reason));
    })
      .then((fn) => {
        this._unlistenLogout = fn;
      })
      .catch(() => {});

    // 宿主同步长连接得知会话已被服务端判死（内测问题 0077）：未登录或原因未登记时不动，
    // 否则交给与 4219 / 4220 相同的单飞登出（经 authStore 注册的处理方）。
    listenHostEvent(EVENT.HOST.AUTH_SESSION_INVALIDATED, (event) => {
      const reason = parseSessionEndReason(event.payload?.reason);
      if (reason !== SESSION_END_REASON.PASSWORD_CHANGED) {
        logger.info(`[auth] session invalidated event ignored reason=${event.payload?.reason}`);
        return;
      }
      if (!this._userAccess && !this._enterpriseAccess) return;
      reportPasswordChanged(PASSWORD_CHANGED_SOURCE.SYNC);
    })
      .then((fn) => {
        this._unlistenInvalidated = fn;
      })
      .catch(() => {});

    // 宿主「需要改密」标志翻转（Q-91，§2.55）：不是会话失效，只交给 authStore 进出改密页。
    // `source` 只供日志，不分支；revoke 不发 cleared，由 `auth_session_invalidated` 收口。
    const passwordChangeListeners: Array<Promise<() => void>> = [
      listenHostEvent(EVENT.HOST.AUTH_PASSWORD_CHANGE_REQUIRED, (event) => {
        logger.info(`[auth] password change required source=${event.payload?.source}`);
        reportPasswordChangeRequired(PASSWORD_CHANGE_REQUIRED_SOURCE.HOST_EVENT);
      }),
      listenHostEvent(EVENT.HOST.AUTH_PASSWORD_CHANGE_CLEARED, (event) => {
        logger.info(`[auth] password change cleared source=${event.payload?.source}`);
        reportPasswordChangeCleared();
      }),
    ];
    for (const pending of passwordChangeListeners) {
      pending.then((fn) => this._unlistenPasswordChange.push(fn)).catch(() => {});
    }

    // Sidecar 直连 DAB 收到 4223 时宿主不知情：sidecarFetch 抛出的结构化 `code` 也要转去改密页。
    this._unlistenPasswordChange.push(
      onSidecarHttpError((error) => {
        reportIfPasswordChangeRequiredCode(error.code);
      }),
    );
  }

  dispose() {
    this._unlistenToken?.();
    this._unlistenLogout?.();
    this._unlistenInvalidated?.();
    for (const unlisten of this._unlistenPasswordChange.splice(0)) unlisten();
  }
}
