/**
 * 冻结后的辅助程序冒烟（sidecar-smoke.mjs）里不碰进程的部分：管道帧怎么拆、握手怎么算过、给它什么环境。
 *
 * 为什么要有：12-15 official 包装好以后辅助程序起不来（app.api.share_summary_routes 没冻结进去：那个模块是
 * team_routes.py 用 importlib 按名字 import 的，PyInstaller 看不见），出包、包检查全过，到虚拟机里才发现。
 * 路由都在模块 import 时挂上（python/app/main.py），挂完才发 ready，所以扮演宿主走一遍握手，就把这个形态
 * 要用的路由全 import 了一遍：官方版按团队版（release）起，挂团队版专有路由；Me 按 me 起，登记 Me 内核组件。
 *
 * 管道协议（宿主 src-tauri/src/ipc/sidecar_pipe_session.rs，Python 侧 python/app/ipc/pipe/）：
 * 每帧 u32 大端长度 + u8 帧类型 + 载荷，JSON 帧是带 kind 的对象。辅助程序一进门同步发 hello，
 * import 完、组件起完发 ready（components 是各组件的报告）；超过 5 秒没起完的组件先报 COMPONENT_START_TIMEOUT，
 * 起完补发 note{method: component.ready}。宿主关掉它的标准输入，它就收尾退出。
 * 下面的名字和值从 python/app/ipc/generated_constants.py 抄来，sidecar-smoke-core.test.mjs 逐个对照。
 */
import path from "node:path";

export const PIPE = {
  HEAD_BYTES: 5,
  TYPE_JSON: 1,
  TYPE_BINARY: 2,
  MAX_PAYLOAD_BYTES: 8388608,
  PROTOCOL_VERSION: 1,
};
export const FIELD = {
  KIND: "kind",
  METHOD: "method",
  PARAMS: "params",
  OK: "ok",
  CODE: "code",
  MESSAGE: "message",
  COMPONENTS: "components",
  PROTOCOL_VERSION: "protocol_version",
  NAME: "name",
  REPORT: "report",
};
export const KIND = { HELLO: "hello", READY: "ready", NOTE: "note" };
export const METHOD_COMPONENT_READY = "component.ready";
export const CODE_COMPONENT_START_TIMEOUT = "COMPONENT_START_TIMEOUT";

/** 宿主给辅助程序的环境变量（src-tauri/src/sidecar/command.rs、launch_env.rs、unpack_tmp.rs、me_core/mod.rs）。 */
export const SIDECAR_ENV = {
  FLAVOR: "STABLEDGE_FLAVOR",
  LOG_DIR: "STABLEDGE_LOG_DIR",
  TMPDIR_RESTORE: "STABLEDGE_TMPDIR_RESTORE",
  ME_CORE_DIR: "STABLEDGE_ME_CORE_DIR",
};
/** 形态名：宿主 src-tauri/src/flavor.rs 的 FLAVOR_NAME。 */
export const SIDECAR_FLAVOR = { RELEASE: "release", ME: "me" };
/** Me 内核组件登记的名字（python/app/llm/core/mh_boot.py 的 COMPONENT_NAME）。 */
export const ME_CORE_COMPONENT = "me_core";
/** 各形态 ready 里必须有、并且要报 ok 的组件：Me 不登记内核就等于没按 me 起。 */
const EXPECTED_COMPONENTS = {
  [SIDECAR_FLAVOR.RELEASE]: [],
  [SIDECAR_FLAVOR.ME]: [ME_CORE_COMPONENT],
};

/**
 * 各阶段最长等多久（毫秒）。12-15 虚拟机里装好的包从起到 ready 3.3～3.4 秒；构建容器里第一次跑要解包两百多 MB，
 * 按几十倍留。宿主自己等 hello 30 秒（HELLO_TIMEOUT_MS），这里只多不少。
 */
export const SMOKE_TIMEOUT_MS = {
  HELLO: 120_000,
  READY: 300_000,
  LATE_COMPONENTS: 120_000,
  EXIT: 30_000,
};

export function expectedComponents(flavor) {
  const names = EXPECTED_COMPONENTS[flavor];
  if (!names) {
    const known = Object.values(SIDECAR_FLAVOR).join("、");
    throw new Error(`不认识的辅助程序形态 ${flavor}（只认 ${known}）`);
  }
  return names;
}

/** 管道上读到的字节 → 一帧帧。push 返回这次拼出来的完整帧：JSON 帧是对象，二进制帧是 { binary: 长度 }。 */
export class FrameReader {
  #pending = Buffer.alloc(0);

  push(chunk) {
    this.#pending = Buffer.concat([this.#pending, chunk]);
    const frames = [];
    while (this.#pending.length >= PIPE.HEAD_BYTES) {
      const length = this.#pending.readUInt32BE(0);
      const type = this.#pending.readUInt8(4);
      if (length > PIPE.MAX_PAYLOAD_BYTES) {
        throw new Error(`帧长 ${length} 超过上限 ${PIPE.MAX_PAYLOAD_BYTES}`);
      }
      if (type !== PIPE.TYPE_JSON && type !== PIPE.TYPE_BINARY) {
        throw new Error(`不认识的帧类型 ${type}`);
      }
      if (this.#pending.length < PIPE.HEAD_BYTES + length) break;
      const payload = this.#pending.subarray(PIPE.HEAD_BYTES, PIPE.HEAD_BYTES + length);
      this.#pending = this.#pending.subarray(PIPE.HEAD_BYTES + length);
      frames.push(type === PIPE.TYPE_JSON ? parseJsonFrame(payload) : { binary: length });
    }
    return frames;
  }

  /** 有没有读了一半的帧（进程退出时还有，说明它是写到一半死的）。 */
  get partial() {
    return this.#pending.length > 0;
  }
}

function parseJsonFrame(payload) {
  let msg;
  try {
    msg = JSON.parse(payload.toString("utf8"));
  } catch (err) {
    throw new Error(`JSON 帧读不懂：${err.message}`, { cause: err });
  }
  if (msg === null || typeof msg !== "object" || typeof msg[FIELD.KIND] !== "string") {
    throw new Error("JSON 帧不是带 kind 的对象");
  }
  return msg;
}

/** 一个组件的报告 → 日志里的一小段。 */
export function componentText(name, report) {
  if (report?.[FIELD.OK] === true) {
    const extra = Object.entries(report)
      .filter(([key]) => key !== FIELD.OK)
      .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`);
    return extra.length > 0 ? `${name} ok（${extra.join("，")}）` : `${name} ok`;
  }
  const code = report?.[FIELD.CODE] ?? "没有 code";
  const message = report?.[FIELD.MESSAGE] ? `：${report[FIELD.MESSAGE]}` : "";
  return `${name} 失败 ${code}${message}`;
}

/**
 * 握手怎么算过。依次喂进读到的帧（onFrame），返回 { stage, done, error }：
 * stage 是现在等什么（hello、ready、组件补报），done 表示全过了，error 是第一处不对（之后再喂也不变）。
 * 不认识的帧（宿主方向的调用、别的通知）不管：辅助程序起来以后可能先向宿主要东西，不算错。
 */
export class Handshake {
  stage = KIND.HELLO;
  done = false;
  error = null;
  components = [];
  #expected;
  #waiting = new Set();

  constructor(flavor) {
    this.#expected = expectedComponents(flavor);
  }

  onFrame(msg) {
    if (this.done || this.error || msg.binary !== undefined) return this;
    const kind = msg[FIELD.KIND];
    if (this.stage === KIND.HELLO) return this.#hello(msg, kind);
    if (this.stage === KIND.READY && kind === KIND.READY) return this.#ready(msg);
    if (this.stage === KIND.NOTE && kind === KIND.NOTE) return this.#late(msg);
    return this;
  }

  #fail(text) {
    this.error = text;
    return this;
  }

  #hello(msg, kind) {
    if (kind !== KIND.HELLO) return this.#fail(`第一帧应为 hello，读到 ${kind}`);
    const version = msg[FIELD.PROTOCOL_VERSION];
    if (version !== PIPE.PROTOCOL_VERSION) {
      return this.#fail(`hello 的协议版本是 ${version}，应为 ${PIPE.PROTOCOL_VERSION}`);
    }
    this.stage = KIND.READY;
    return this;
  }

  #ready(msg) {
    const reports = msg[FIELD.COMPONENTS] ?? {};
    if (reports === null || typeof reports !== "object" || Array.isArray(reports)) {
      return this.#fail("ready 里的 components 不是对象");
    }
    const missing = this.#expected.filter((name) => !(name in reports));
    if (missing.length > 0) return this.#fail(`ready 里没有组件 ${missing.join("、")}`);
    for (const [name, report] of Object.entries(reports)) {
      if (report?.[FIELD.CODE] === CODE_COMPONENT_START_TIMEOUT) {
        this.#waiting.add(name);
        continue;
      }
      this.components.push(componentText(name, report));
      if (report?.[FIELD.OK] !== true)
        return this.#fail(`组件没起来：${componentText(name, report)}`);
    }
    return this.#settle(KIND.NOTE);
  }

  #late(msg) {
    if (msg[FIELD.METHOD] !== METHOD_COMPONENT_READY) return this;
    const name = msg[FIELD.PARAMS]?.[FIELD.NAME];
    if (!this.#waiting.has(name)) return this;
    this.#waiting.delete(name);
    const report = msg[FIELD.PARAMS]?.[FIELD.REPORT];
    this.components.push(`${componentText(name, report)}（补报）`);
    if (report?.[FIELD.OK] !== true)
      return this.#fail(`组件没起来：${componentText(name, report)}`);
    return this.#settle(KIND.NOTE);
  }

  #settle(next) {
    if (this.#waiting.size === 0) this.done = true;
    else this.stage = next;
    return this;
  }

  /** 还在等补报的组件。 */
  get waiting() {
    return [...this.#waiting];
  }
}

/**
 * 给冻结出来的辅助程序的环境：从零拼，不继承出包流程的（那里有 PIP_CONSTRAINT、PYTHON* 之类），
 * 家目录、XDG 目录、日志、解包目录全在 root 下，跑完整个删掉，不往出包用户的家目录写任何东西。
 * 返回 { env, dirs }：dirs 是要先建好的目录。
 */
export function smokeEnv({ root, flavor, basePath }) {
  const home = path.join(root, "home");
  const dirs = {
    home,
    config: path.join(home, ".config"),
    data: path.join(home, ".local", "share"),
    cache: path.join(home, ".cache"),
    state: path.join(home, ".local", "state"),
    logs: path.join(root, "logs"),
    unpack: path.join(root, "unpack"),
    tmp: path.join(root, "tmp"),
    meCore: path.join(root, "me-core"),
  };
  const env = {
    PATH: basePath,
    LANG: "C.UTF-8",
    HOME: dirs.home,
    XDG_CONFIG_HOME: dirs.config,
    XDG_DATA_HOME: dirs.data,
    XDG_CACHE_HOME: dirs.cache,
    XDG_STATE_HOME: dirs.state,
    // 宿主让 PyInstaller 解包到自己的目录，原来的 TMPDIR 托它转回（python/connector_app/onefile_tmpdir.py）。
    TMPDIR: dirs.unpack,
    [SIDECAR_ENV.TMPDIR_RESTORE]: `set:${dirs.tmp}`,
    [SIDECAR_ENV.LOG_DIR]: dirs.logs,
    [SIDECAR_ENV.FLAVOR]: flavor,
  };
  if (flavor === SIDECAR_FLAVOR.ME) env[SIDECAR_ENV.ME_CORE_DIR] = dirs.meCore;
  else delete dirs.meCore;
  return { env, dirs: Object.values(dirs) };
}
