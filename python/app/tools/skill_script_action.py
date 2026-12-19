from __future__ import annotations

import logging
import sys
from pathlib import Path

from app.hooks.boundary import guard_not_in_hook
from app.runtime.context import current_thread_id, current_tool_call_id
from app.security_proxy import RustSecurityProxy
from app.security_proxy.skill_script import SealedScriptExecuteRequest, SkillScriptExecuteRequest
from app.skills.bundled import BundledFileError, resolve_bundled_file
from app.skills.constants import (
    SKILL_SCRIPT_MAX_ARG_BYTES,
    SKILL_SCRIPT_MAX_ARGV_ITEMS,
    SKILL_SCRIPT_MAX_NETWORK_HOSTS,
    SKILL_SCRIPT_MAX_TIMEOUT_SECONDS,
)
from app.skills.network_adapters import declared_network_hosts
from app.skills.registry import SEALED_ARTIFACT_NOT_AVAILABLE, SkillMetadata, SkillRegistry
from app.tools.skill_file_actions import lookup_skill
from app.tools.skill_script_platform_hints import (
    platform_gateway_error_hints,
    sandbox_unavailable_reason_hint,
)
from app.tools.skill_script_prepare_wait import call_until_prepared, gateway_error_body

logger = logging.getLogger(__name__)


async def run_skill_script(
    registry: SkillRegistry,
    skill_name: str | None,
    path: str | None,
    argv: list[str],
    timeout_seconds: int,
    network_hosts: list[str] | None,
    skill_uuid: str | None = None,
) -> str:
    from app.config import config

    skill = lookup_skill(registry, skill_name, skill_uuid)
    if isinstance(skill, str):
        return skill
    if skill.is_sealed:
        return await run_sealed_skill_script(skill, path, argv, timeout_seconds)
    if not skill.enabled:
        return f"Error: Skill '{skill.name}' is currently disabled."
    if not skill.dir_hash:
        return "Error: Skill content hash is missing; rescan or reinstall the Skill."
    if skill.is_builtin:
        if not registry.is_loaded(skill.name):
            return "Error: load the builtin Skill before running one of its scripts."
        await grant_loaded_builtin(registry, skill.name)
    normalized = (path or "").strip().replace("\\", "/")
    if not normalized.startswith("scripts/"):
        return "Error: run_script path must be inside the Skill's scripts/ directory."
    if (
        not 1 <= timeout_seconds <= SKILL_SCRIPT_MAX_TIMEOUT_SECONDS
        or len(argv) > SKILL_SCRIPT_MAX_ARGV_ITEMS
        or any(len(item.encode("utf-8")) > SKILL_SCRIPT_MAX_ARG_BYTES for item in argv)
    ):
        return "Error: run_script arguments or timeout exceed the fixed safety limits."
    effective_hosts = network_hosts
    if effective_hosts is None:
        effective_hosts, _ = declared_network_hosts(skill)
    if len(effective_hosts) > SKILL_SCRIPT_MAX_NETWORK_HOSTS:
        return "Error: too many network hosts requested."
    try:
        resolve_bundled_file(skill, normalized)
    except BundledFileError as exc:
        return f"Error: {exc}"
    thread_id = current_thread_id.get() or ""
    tool_call_id = current_tool_call_id.get() or ""
    if not thread_id or not tool_call_id:
        return "Error: run_script requires an active thread and tool call."
    request = SkillScriptExecuteRequest(
        thread_id=thread_id,
        tool_call_id=tool_call_id,
        skill_name=skill.name,
        expected_dir_hash=skill.dir_hash,
        path=normalized,
        argv=argv,
        timeout_seconds=timeout_seconds,
        network_hosts=effective_hosts,
    )
    try:
        proxy = RustSecurityProxy(config.rust_security_url)
        result = await call_until_prepared(lambda: proxy.skill_script_execute(request))
    except Exception as exc:
        code = gateway_error_code(exc)
        logger.warning(
            "skill run_script failed skill=%s path_len=%d code=%s error=%s",
            skill.name,
            len(normalized),
            code or "-",
            type(exc).__name__,
        )
        hint = _GATEWAY_ERROR_HINTS.get(code)
        if hint:
            # 仅 Linux、沙箱不可用、宿主带了认得的原因码时多一句怎么修；其余情形是空串，提示和原来一样。
            reason = sandbox_unavailable_reason_hint(sys.platform, code, gateway_error_body(exc))
            return f"{code}: {hint}{reason}"
        return f"Error executing Skill script: {exc}"
    return (
        f"status={result.status}\n"
        f"exit_code={result.exit_code}\n"
        f"duration_ms={result.duration_ms}\n"
        f"truncated={str(result.truncated).lower()}\n"
        f"stdout:\n{result.stdout}\n"
        f"stderr:\n{result.stderr}"
    )


async def run_sealed_skill_script(
    skill: SkillMetadata,
    path: str | None,
    argv: list[str],
    timeout_seconds: int,
) -> str:
    """sealed 企业 Skill：本机没有明文，脚本由宿主从静态加密仓解密到临时目录沙盒执行（api/12 §5）。

    联网声明不由这里（也不由模型）决定——宿主只认本地表里的 `public_meta.local_tools`；
    声明不限制能访问哪些网站，只决定联网助手未就绪时报错还是断网跑。
    高风险确认已在 `tool_confirm` 逐次完成；防重放由宿主 `tool_call_id` 账本保证。
    """
    from app.config import config

    guard_not_in_hook("sealed script gateway / local script key")
    normalized = (path or "").strip().replace("\\", "/")
    if not normalized.startswith("scripts/"):
        return "Error: run_script path must be inside the Skill's scripts/ directory."
    if (
        not 1 <= timeout_seconds <= SKILL_SCRIPT_MAX_TIMEOUT_SECONDS
        or len(argv) > SKILL_SCRIPT_MAX_ARGV_ITEMS
        or any(len(item.encode("utf-8")) > SKILL_SCRIPT_MAX_ARG_BYTES for item in argv)
    ):
        return "Error: run_script arguments or timeout exceed the fixed safety limits."
    if not skill.skill_uuid or not skill.version_uuid:
        return f"{SEALED_ARTIFACT_NOT_AVAILABLE}: Skill '{skill.name}' 缺少固定版本标识，无法定位本机脚本。"
    thread_id = current_thread_id.get() or ""
    tool_call_id = current_tool_call_id.get() or ""
    if not thread_id or not tool_call_id:
        return "Error: run_script requires an active thread and tool call."
    request = SealedScriptExecuteRequest(
        thread_id=thread_id,
        tool_call_id=tool_call_id,
        skill_uuid=skill.skill_uuid,
        version_uuid=skill.version_uuid,
        path=normalized,
        argv=argv,
        timeout_seconds=timeout_seconds,
    )
    try:
        proxy = RustSecurityProxy(config.rust_security_url)
        result = await call_until_prepared(lambda: proxy.skill_script_execute_sealed(request))
    except Exception as exc:
        code = gateway_error_code(exc)
        logger.warning(
            "sealed skill run_script failed skill_uuid=%s path_len=%d code=%s error=%s",
            skill.skill_uuid,
            len(normalized),
            code or "-",
            type(exc).__name__,
        )
        if code:
            return f"{code}: {sealed_error_hint(code)}"
        return f"Error executing Skill script: {exc}"
    return (
        f"status={result.status}\n"
        f"exit_code={result.exit_code}\n"
        f"duration_ms={result.duration_ms}\n"
        f"truncated={str(result.truncated).lower()}\n"
        f"replayed={str(result.replayed).lower()}\n"
        f"stdout:\n{result.stdout}\n"
        f"stderr:\n{result.stderr}"
    )


#: 宿主 Security Gateway 的稳定错误码 → 给模型的可自愈提示。
#: 本地 Skill 与 sealed 企业 Skill 的 `run_script` 共用同一沙盒路由，这些码两边都会出现。
_GATEWAY_ERROR_HINTS = {
    "SKILL_SCRIPT_WORKSPACE_UNAVAILABLE": (
        "当前对话没有可用的本地写入根（尚未配置全局目录、SSH 远程对话，或联调组首个成员为远程），"
        "Skill 脚本沙盒需要已配置的全局目录或本地项目工作区作为唯一可写根，因此拒绝执行。"
        "这不是脚本或登录凭据的问题，重试无效；请先配置全局目录，或在本地项目工作区内新建对话。"
    ),
    # 沙箱可写根等于或落在应用数据 / 安装目录里（宿主 SandboxPolicy::validate 拦截），重试无效。
    # 包住它们时 Windows 会遮挡后照常执行，只有 macOS 仍按此拒绝。
    "SKILL_SCRIPT_WORKSPACE_PROTECTED": (
        "项目目录就是 StablEdge 的应用数据或安装目录，或位于其中（macOS 上包住它们也算），"
        "为安全起见不能在这里运行脚本。这不是脚本本身的问题，重试无效；请让用户把项目绑定到"
        "应用数据与安装目录以外的普通文件夹（macOS 上若是包住了它们，改绑到更具体的子目录）后再运行。"
    ),
    # 只有声明了联网的脚本才会报这个码；未声明的脚本在助手未就绪时断网继续跑。
    "SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED": (
        "这个脚本声明了需要联网，但沙箱联网未启用：正式版在「设置 › 高级与诊断 › Skill 脚本沙箱联网」开启；"
        "调试版需以 STABLEDGE_WFP_DEV_HELPER=1 重启。"
    ),
    "SKILL_SCRIPT_SANDBOX_NETWORK_HELPER_OUTDATED": (
        "沙箱联网助手版本过旧（升级后仍是老版本），需要修复：请让用户到「设置 › 高级与诊断 › Skill 脚本沙箱联网」"
        "点「修复」（需要管理员确认）后重试。这不是脚本本身的问题，修复前重试无效。"
    ),
    "SKILL_SCRIPT_BASH_RUNTIME_NOT_FOUND": "本机未安装 Git Bash，无法运行 .sh 脚本；请安装 Git for Windows。",
    "SKILL_SCRIPT_TIMEOUT": "脚本超过 timeout_seconds 仍未结束，已被宿主终止。",
    # 这次调用的所有进程加起来超了沙箱的内存上限；脚本跑过、输出不交回，原样重试结果相同（不分平台）。
    "SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED": (
        "脚本用的内存超过了沙盒的内存上限（这次调用里所有进程加起来算），已被宿主终止，这次运行的输出没有保留。"
        "脚本已经运行过，可能留下了做到一半的结果；原样重试结果相同，不要立即重试同一调用，"
        "也不要改用终端或 shell 工具运行同一个脚本。可以换更小的输入或分批处理后再运行，否则请把这个错误告诉用户。"
    ),
    # Windows 遮挡结束后没能恢复受保护目录的继承；脚本多半已跑完，宿主下次启动会再恢复。
    "SKILL_SCRIPT_SANDBOX_RESTORE_FAILED": (
        "脚本已运行，但宿主没能把应用数据目录的权限恢复原样，下次启动 StablEdge 时会自动再恢复。"
        "不要立即重试同一调用；请告知用户重启 StablEdge 后再运行。"
    ),
    # Q-87：本地 Skill 运行快照的两类上限；只出现在本地 Skill，重试无效。
    "SKILL_SCRIPT_SNAPSHOT_TOO_LARGE": (
        "这个 Skill 太大，超过了运行快照上限（5 万个文件 / 单文件 128 MiB / 合计 1 GiB），"
        "无法运行它的脚本。重试无效；需要精简 Skill 目录后重新安装。"
    ),
    "SKILL_SCRIPT_SNAPSHOT_PATH_TOO_LONG": (
        "这个 Skill 里有路径过长的文件或目录，超过了运行快照的路径长度上限，无法运行它的脚本。"
        "这不是体积问题，重试无效；需要缩短 Skill 内的目录层级或文件名后重新安装。"
    ),
    # Q-94：准备阶段单独计时，超时不等于脚本超时；宿主后台继续准备，重试即命中缓存。
    "SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT": (
        "快照准备超时：宿主准备这个 Skill 的运行快照超过了时间预算，脚本还没有开始运行。"
        "后台仍在准备，稍后重试同一调用即可；不必调大 timeout_seconds，也不必修改 Skill。"
    ),
    # Windows 启动前核验遮挡没通过（fail closed）：应用数据里有给沙箱身份的显式允许，重试结果不变。
    "SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE": (
        "宿主在启动脚本前核验发现：StablEdge 的应用数据目录里有对应用容器（AppContainer）显式放开的权限，"
        "无法确认脚本读不到这些数据，因此没有启动脚本。这不是脚本本身的问题，重试无效；"
        "请告知用户检查应用数据目录的权限，去掉对 ALL APPLICATION PACKAGES 或 S-1-15-2-* 的显式授权后再运行。"
    ),
    # 只在 Sidecar 自动重试累计超过上限后才会交给模型；后台任务仍在铺，重试会接上。
    "SKILL_SCRIPT_SANDBOX_PREPARING": (
        "这是在当前项目里第一次运行脚本，沙盒还在为项目目录准备权限（目录很大时要几分钟，只做一次），"
        "脚本还没有开始运行。稍后重试同一调用会接着准备；不必调大 timeout_seconds，也不必修改 Skill。"
    ),
    # 同上，但登记是上次中断留下的 Pending：要让模型（和转述给用户的话）说清是续铺、不是卡住或从头来。
    "SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING": (
        "沙盒权限还没准备好：上次为这个项目准备权限时中断了（被停止、StablEdge 被关闭或断电），"
        "现在正在接着准备，已处理过的部分不会重做；脚本还没有开始运行。请告知用户正在接着准备，"
        "稍后重试同一调用即可；不必调大 timeout_seconds，也不必修改 Skill。"
    ),
    "SKILL_SCRIPT_SANDBOX_NETWORK_BUSY": (
        "同一项目里正有另一个联网方式不同的脚本在运行（一个联网、一个断网），沙盒不能同时按两种方式运行。"
        "脚本还没有开始运行；等那个脚本结束后重试同一调用即可。"
    ),
}
# Linux 上覆盖沙箱不可用和 bash 缺失两条提示，其他平台不变。
_GATEWAY_ERROR_HINTS.update(platform_gateway_error_hints(sys.platform))

#: sealed 企业 Skill 专有码（本机无明文、密文仓/密钥/版本相关）。
_SEALED_ERROR_HINTS = {
    **_GATEWAY_ERROR_HINTS,
    SEALED_ARTIFACT_NOT_AVAILABLE: "该企业 Skill 的脚本尚未在本机落地（等待同步或已被撤回），暂不能执行。",
    "SKILL_SCRIPT_NOT_FOUND": "该版本的脚本清单里没有这个路径。",
    "SKILL_ARTIFACT_INTEGRITY_FAILED": "本机脚本密文校验失败，已丢弃并将在下次同步重拉；请稍后重试。",
    "SKILL_SCRIPT_KEY_UNAVAILABLE": "本机脚本密钥不可用（系统钥匙串不可访问），暂不能执行。",
    "SKILL_SCRIPT_VERSION_MISMATCH": "本机安装的版本已变化，请重新加载该 Skill 后再试。",
    "SKILL_TOOL_REPLAYED": "同一工具调用已执行过且参数不同或仍在执行，未重复执行。",
}


def sealed_error_hint(code: str) -> str:
    return _SEALED_ERROR_HINTS.get(code, "宿主拒绝执行该企业 Skill 脚本。")


def gateway_error_code(exc: Exception) -> str:
    """从 Security Gateway 结构化错误体里取稳定 `code`；取不到返回空串。"""
    code = gateway_error_body(exc).get("code")
    return code if isinstance(code, str) and code else ""


def builtin_has_scripts(skill: SkillMetadata) -> bool:
    """内置 Skill 是否带 `scripts/` 目录；没有就没有可授权的脚本执行。"""
    return bool(skill.source_path) and (Path(skill.source_path) / "scripts").is_dir()


async def grant_loaded_builtin(registry: SkillRegistry, skill_name: str) -> None:
    from app.config import config

    skill = registry.get(skill_name)
    thread_id = current_thread_id.get() or ""
    if skill is None or not skill.is_builtin or not thread_id:
        return
    # 纯文档型内置 Skill 不需要脚本授权；跳过宿主往返，避免它因授权链路问题而加载失败。
    if not builtin_has_scripts(skill):
        return
    await RustSecurityProxy(config.rust_security_url).skill_script_grant(
        thread_id=thread_id,
        skill_name=skill.name,
        expected_dir_hash=skill.dir_hash,
        source_path=skill.source_path,
    )
