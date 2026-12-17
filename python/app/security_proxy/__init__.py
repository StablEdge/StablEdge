"""Security Gateway proxy facade with patch-compatible package exports."""

from app.config import config

from .base import BaseMixin
from .browser import BrowserMixin
from .cicd import CicdMixin
from .client import (
    _SECURITY_GATEWAY_TRUST_ENV,
    _loopback_client,
    close_loopback_client,
)
from .cloud_drive import CloudDriveMixin
from .cloud_drive_upload import CloudDriveUploadMixin
from .errors import BrowserToolError, _extract_gateway_error, _raise_with_body
from .file import FileMixin
from .media_transcribe import MediaTranscribeMixin
from .memory import MemoryMixin
from .office import OfficeMixin
from .plugin import PluginMixin
from .question import QuestionMixin
from .rule_proposal import RuleProposalMixin
from .sandbox_branch import SandboxBranchMixin
from .schedule import ScheduleMixin
from .shell import ShellMixin
from .skill_script import SkillScriptMixin
from .subagent_report import SubagentReportMixin
from .theme import ThemeMixin
from .worktree import WorktreeMixin


class RustSecurityProxy(
    SkillScriptMixin,
    PluginMixin,
    FileMixin,
    BrowserMixin,
    ShellMixin,
    OfficeMixin,
    MemoryMixin,
    RuleProposalMixin,
    WorktreeMixin,
    SandboxBranchMixin,
    CicdMixin,
    CloudDriveMixin,
    SubagentReportMixin,
    CloudDriveUploadMixin,
    MediaTranscribeMixin,
    QuestionMixin,
    ScheduleMixin,
    ThemeMixin,
    BaseMixin,
):
    """Proxy all security-sensitive operations through the Rust Security Gateway."""


__all__ = [
    "BrowserToolError",
    "RustSecurityProxy",
    "_SECURITY_GATEWAY_TRUST_ENV",
    "_extract_gateway_error",
    "_loopback_client",
    "_raise_with_body",
    "close_loopback_client",
    "config",
]
