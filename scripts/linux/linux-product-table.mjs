/**
 * Linux 包各产品形态的期望值（规则和取法在 linux-product.mjs，业务代码从那里引）。字段：
 * - pkgName：包名，安装布局全部由它推出（layoutOf）；displayName、summary、license、homepage：包的元数据；
 * - licenseApproved：许可正文定稿没有；没定稿只许出测试包，正式渠道拒绝出包（build-packages-core.mjs 的 productProblems）；
 * - urlScheme：桌面入口登记的链接协议（tauri 配置的 deep-link）；polkitPrefix：更新授权动作的前缀；
 * - frozenHelpers：包里辅助程序去掉「包名-」前缀后的名字 → python/build.py 冻结出来的名字；
 * - tauriConfigs：依次传给打包工具的配置（相对仓库根），最后一份定 externalBin；
 * - renderedDir：渲染出来的随包脚本、配置所在的目录（相对仓库根），官方版为 null（用原文件）；
 * - cargoFeatures、viteFlavor：编主程序、更新安装小程序时多开的 feature，前端构建的 VITE_STABLEDGE_FLAVOR；
 * - sidecarFlavor：宿主给辅助程序的 STABLEDGE_FLAVOR（src-tauri/src/flavor.rs 的 FLAVOR_NAME），冻结后冒烟按它起；
 * - cli、terminal、seplugin：带不带 /usr/bin/stabledge 命令行小程序、出不出纯终端包、登不登记 .seplugin；
 * - terminalCommand、terminalSummary：纯终端包里指向终端版客户端的那条 /usr/bin 软链的名字（用户敲的命令）、纯终端包的
 *   一句话简介。纯终端包的包名、客户端和宿主的名字由包名推出（layoutOf）；
 * - terminalProgramMarkers：纯终端包里的宿主和客户端二进制里 required 每个都得有、forbidden 一个都不许有的字面量，
 *   用来认「编成了这个形态」「没带别的形态的东西」（package-product.mjs 的 programLiteralRules，另加禁用公钥和
 *   release-literals 的地址明文）；allowed 是含禁用串但放行的字面量（整串和它被编译器拆出来的块，见 package-product.mjs）；
 * - docFiles：装进 /usr/share/doc/<包名>/ 的文件名 → 仓库里的源文件（相对仓库根）；源文件在 GENERATED_DOC_DIR 下的不入库，
 *   出包前生成（缺了 tauri build 和包检查都失败）；
 * - forbiddenPythonDists：包里任何一段路径以这些名字开头就不放行（Me 禁 lang 系）；
 * - versionFile：版本号以哪个文件顶层的 version 为准；releaseFilesDir：package-version、package-revision 所在目录；
 * - forbiddenUpdaterKeyIds：不许用的更新公钥（key id，大写十六进制）；
 * - updaterManifests：正式包必须按顺序用的几份更新清单（null 不查、不出 latest.json 片段）。每一份是
 *   { endpoint：清单地址, download：这份清单里包的下载地址模板（DOWNLOAD_VAR 的两个变量） }；
 *   更新插件按这个顺序试，前一份拿不到才用后一份；updaterEndpointVariables：Linux 地址里必须带的变量；
 * - sidecarConstraints：冻结辅助程序时 pip 的约束清单（相对仓库根）。Me 的辅助程序多装本地模型组件、不装 lang 系，
 *   装出来的不是同一套，各用各的；
 * - mhBundle：辅助程序带不带本地模型组件（MH 的 wheel 和它的依赖，见 me-mh-linux.mjs）；
 * - openapiAllowedDrift：约束清单和官方版不是同一份时，这个形态的依赖下导出的 OpenAPI 和官方版依赖下导出的
 *   允许差的那几处（sidecar-openapi-core.mjs 的差异写法，精确到种类、路径和两边的值）；多出的、写了没出现的都让出包失败；
 * - releaseCheckChannel：出包第一步跑 check:release 时给它的 STABLEDGE_BUILD_CHANNEL，null 是沿用这次出包的渠道。
 *   Me 用仓库给它的 me 渠道（release-channel.mjs）：它不带我们的服务器表（前端换成 serverRegistry.me.ts，
 *   宿主的源站清单是空的），「只许正式服务器」那两项对它不成立；其余几项照查。Windows 的 build-me.mjs 也是这个渠道。
 */
import { BUILD_CHANNEL } from "../release-channel.mjs";
import { LINUX_ENDPOINT_VARIABLES } from "../release-updater.mjs";

export const LINUX_PRODUCT = { OFFICIAL: "official", ME: "me" };
/**
 * 出包前生成、不入库的随包文档所在目录（相对仓库根，带结尾斜杠）。Me 的 THIRD_PARTY_LICENSES 由
 * scripts/gen-third-party-licenses.mjs 生成在这里（许可 P0-1）；单测不要求仓库里有这里的文件。
 */
export const GENERATED_DOC_DIR = "src-tauri/resources/me-licenses/";
/** 下载地址模板里的两个变量：应用比的版本（不带修订号）、包的文件名。 */
export const DOWNLOAD_VAR = { VERSION: "{version}", FILE: "{file}" };
/** Me 的公开仓库（还没建，以用户最后建的为准；只改这一处）。 */
const ME_REPO = "https://github.com/stabledge/stabledge";
/** Me 的国内备用更新地址（用户 12-17 定，排在 GitHub 前面）。和 Me 的 tauri.me.conf.json 对不上时以 Me 为准。 */
const ME_CN = "https://stabledge.cn/me";
/** 官方版的站点（主页、下载页）。 */
const OFFICIAL_SITE = "stabledge.com";
/** 官方版的应用标识（src-tauri/tauri.conf.json 的 identifier）。 */
const OFFICIAL_IDENTIFIER = "com.agent-desktop.app";
/** Me 的应用标识（tauri.me.conf.json 的 identifier，tui/ 的 flavor.rs 里 Me 的 APP_IDENTIFIER）。 */
const ME_IDENTIFIER = "com.stabledge.me";
/**
 * Me 纯终端包程序里含官方站点子串、但放行的字面量（维护者 12-18 代定，就这两项，不再加）：
 * Q-511 定的 Me 公开中转地址（README、PRIVACY 里已公开）；跨设备推送的 APNs topic（iOS 伴侣 App 的包名）。
 */
const ME_ALLOWED_PROGRAM_LITERALS = ["https://relay.stabledge.com", "com.stabledge.companion"];

export const PRODUCTS = {
  [LINUX_PRODUCT.OFFICIAL]: {
    product: LINUX_PRODUCT.OFFICIAL,
    pkgName: "stabledge",
    displayName: "StablEdge",
    summary: "StablEdge desktop AI agent",
    license: "LicenseRef-Proprietary",
    licenseApproved: true,
    homepage: `https://${OFFICIAL_SITE}`,
    urlScheme: "stabledge",
    polkitPrefix: "com.stabledge.update",
    frozenHelpers: { "agent-sidecar": "agent-sidecar", "channel-connector": "channel-connector" },
    tauriConfigs: ["src-tauri/tauri.linux-release.conf.json"],
    renderedDir: null,
    cargoFeatures: [],
    viteFlavor: null,
    sidecarFlavor: "release",
    cli: true,
    terminal: true,
    // 纯终端包这次不改名（终端命令改名对齐表 v2 Q3）：还是 /usr/bin/stabledge → stabledge-tui。
    terminalCommand: "stabledge",
    terminalSummary: "StablEdge AI agent for the terminal",
    terminalProgramMarkers: { required: [], forbidden: [], allowed: [] },
    seplugin: true,
    docFiles: {},
    forbiddenPythonDists: [],
    versionFile: "package.json",
    releaseFilesDir: "src-tauri/linux",
    forbiddenUpdaterKeyIds: [],
    updaterManifests: null,
    updaterEndpointVariables: LINUX_ENDPOINT_VARIABLES,
    sidecarConstraints: "scripts/linux/sidecar-build.constraints.txt",
    mhBundle: false,
    openapiAllowedDrift: [],
    releaseCheckChannel: null,
  },
  [LINUX_PRODUCT.ME]: {
    product: LINUX_PRODUCT.ME,
    pkgName: "stabledge-me",
    displayName: "StablEdge Me",
    summary: "StablEdge Me personal AI agent",
    // Functional Source License 1.1，两年后转 Apache 2.0（SPDX：FSL-1.1-ALv2）。用户 12-16 17:2x 定，维护者转达已获同意；
    // 律师审完之前仓库保持私有。
    license: "FSL-1.1-ALv2",
    licenseApproved: true,
    homepage: ME_REPO,
    urlScheme: "stabledge-me",
    polkitPrefix: "com.stabledge.me.update",
    frozenHelpers: {
      "agent-sidecar": "agent-sidecar-me",
      "channel-connector": "channel-connector-me",
    },
    tauriConfigs: [
      "src-tauri/tauri.me.conf.json",
      "src-tauri/tauri.linux-release.conf.json",
      "src-tauri/tauri.me.linux.conf.json",
    ],
    renderedDir: "src-tauri/linux/me",
    cargoFeatures: ["me"],
    viteFlavor: "me",
    sidecarFlavor: "me",
    cli: false,
    // Me 纯终端版 Linux 对齐稿（.scratch-review/me-tui/Linux对齐稿.md，Q-L1 维护者 12-16 定）：包 stabledge-me-tui，
    // 命令 /usr/bin/seme（和 tui/ 的 flavor.rs 里 Me 的 CLI_NAME 同名），和图形包 stabledge-me 互斥。
    // 出不出另看出包时的开关（STABLEDGE_LINUX_TERMINAL_PACKAGES），这里只说这个形态有纯终端包。
    terminal: true,
    terminalCommand: "seme",
    terminalSummary: "StablEdge Me personal AI agent for the terminal",
    // 对齐稿 §4.2：编进去的标识是 Me 的；官方版的标识、站点不许出现（站点按子串查，只放行 allowed 那两项）。
    terminalProgramMarkers: {
      required: [ME_IDENTIFIER],
      forbidden: [OFFICIAL_IDENTIFIER, OFFICIAL_SITE],
      allowed: ME_ALLOWED_PROGRAM_LITERALS,
    },
    seplugin: false,
    // 许可正文、声明、隐私说明取 Me 导出树里那份（和公开仓库根下的同一份）；deb 的 copyright 就用许可正文。
    // 第三方许可汇总是出包前生成的（GENERATED_DOC_DIR）。
    docFiles: {
      "THIRD_PARTY_NOTICES.md": "THIRD_PARTY_NOTICES.md",
      THIRD_PARTY_LICENSES: `${GENERATED_DOC_DIR}THIRD_PARTY_LICENSES`,
      LICENSE: "export/me-root/LICENSE",
      NOTICE: "export/me-root/NOTICE",
      "PRIVACY.md": "export/me-root/PRIVACY.md",
      copyright: "export/me-root/LICENSE",
    },
    forbiddenPythonDists: ["langgraph", "langchain", "langsmith"],
    // 官方版（团队版）的更新公钥：Me 必须用自己的一把（合入清单 §8）。
    // 版本号以 Me 的 tauri 配置顶层的 version 为准（规划 Q-574）；包号 <版本>-<修订号>，应用里和 latest.json 只比 <版本>。
    versionFile: "src-tauri/tauri.me.conf.json",
    releaseFilesDir: "src-tauri/linux/me",
    forbiddenUpdaterKeyIds: ["4B9F8ABB30261808"],
    // 每一份清单都是三个平台共用的 latest.json，按键名 linux-deb / linux-rpm 分（update-fragment.mjs，和 Me 客户端
    // STATIC_MANIFEST_TARGET 一致），地址不带变量（Me 会话 12-14 定）。两份清单里的包各自指向自己那边的下载地址。
    // 顺序跟 tauri.me.conf.json 一样先 GitHub、再 stabledge.cn（Me fad7dfe22）。
    updaterManifests: [
      {
        endpoint: `${ME_REPO}/releases/latest/download/latest.json`,
        download: `${ME_REPO}/releases/download/v${DOWNLOAD_VAR.VERSION}/${DOWNLOAD_VAR.FILE}`,
      },
      {
        endpoint: `${ME_CN}/latest.json`,
        download: `${ME_CN}/releases/${DOWNLOAD_VAR.VERSION}/${DOWNLOAD_VAR.FILE}`,
      },
    ],
    updaterEndpointVariables: [],
    sidecarConstraints: "scripts/linux/sidecar-build.me.constraints.txt",
    mhBundle: true,
    // 12-15 me-1214d 实测：本地模型组件的锁钉着 fastapi 0.165.2，官方版是 0.165.0；0.165.2 给上传文件的字段多写一个
    // format: binary，别处一样（运行时不受影响，sidecar.ts 里只多一行注释）。全线升到 0.165.2 以后（规划排进 0.4.7）删掉这条。
    openapiAllowedDrift: [
      {
        kind: "added",
        path: "/components/schemas/Body_upload_api_v1_kb_upload_post/properties/file/format",
        product: "binary",
      },
    ],
    releaseCheckChannel: BUILD_CHANNEL.ME,
  },
};
