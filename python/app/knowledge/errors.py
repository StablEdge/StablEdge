"""`knowledge` 工具的错误分类与对模型的固定文案。

文案只描述「发生了什么、模型该怎么做」，不带响应体原文、令牌或请求头；
404 一律表述为「不存在或无权访问」，不向模型暗示对象是否存在（接入方案 §4.3）。
"""

from __future__ import annotations

from enum import StrEnum

from app.credentials.password_change_required import PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE


class KnowledgeErrorCode(StrEnum):
    NOT_FOUND = "KNOWLEDGE_NOT_FOUND"
    FORBIDDEN = "KNOWLEDGE_FORBIDDEN"
    REAL_NAME_REQUIRED = "KNOWLEDGE_REAL_NAME_REQUIRED"
    POLICY_DENIED = "KNOWLEDGE_POLICY_DENIED"
    CONFLICT = "KNOWLEDGE_CONFLICT"
    NAME_CONFLICT = "KNOWLEDGE_NAME_CONFLICT"
    QUOTA_EXCEEDED = "KNOWLEDGE_QUOTA_EXCEEDED"
    INVALID_ARGUMENT = "KNOWLEDGE_INVALID_ARGUMENT"
    RETRIEVE_UNSUPPORTED = "KNOWLEDGE_RETRIEVE_UNSUPPORTED"
    UNAVAILABLE = "KNOWLEDGE_UNAVAILABLE"
    AUTH_REQUIRED = "KNOWLEDGE_AUTH_REQUIRED"
    PASSWORD_CHANGE_REQUIRED = "KNOWLEDGE_PASSWORD_CHANGE_REQUIRED"
    READ_REQUIRED = "KNOWLEDGE_READ_REQUIRED"
    STALE_VERSION = "KNOWLEDGE_STALE_VERSION"
    HEADING_RESERVED = "KNOWLEDGE_HEADING_RESERVED"
    SECTION_NOT_FOUND = "KNOWLEDGE_SECTION_NOT_FOUND"
    SECTION_AMBIGUOUS = "KNOWLEDGE_SECTION_AMBIGUOUS"
    APPROVAL_REQUIRED = "KNOWLEDGE_APPROVAL_REQUIRED"
    DRIVE_NOT_A_FILE = "KNOWLEDGE_DRIVE_NOT_A_FILE"
    DRIVE_TOO_LARGE = "KNOWLEDGE_DRIVE_TOO_LARGE"
    DRIVE_PATH_DENIED = "KNOWLEDGE_DRIVE_PATH_DENIED"
    DRIVE_DOWNLOAD_FAILED = "KNOWLEDGE_DRIVE_DOWNLOAD_FAILED"
    DRIVE_REDIRECT_DENIED = "KNOWLEDGE_DRIVE_REDIRECT_DENIED"
    DRIVE_DOWNLOAD_TOO_LARGE = "KNOWLEDGE_DRIVE_DOWNLOAD_TOO_LARGE"
    DRIVE_UPLOAD_FAILED = "KNOWLEDGE_DRIVE_UPLOAD_FAILED"
    DRIVE_UPLOAD_TOO_LARGE = "KNOWLEDGE_DRIVE_UPLOAD_TOO_LARGE"
    DRIVE_SOURCE_DENIED = "KNOWLEDGE_DRIVE_SOURCE_DENIED"


_MESSAGES: dict[KnowledgeErrorCode, str] = {
    KnowledgeErrorCode.NOT_FOUND: "目标不存在或无权访问。",
    KnowledgeErrorCode.FORBIDDEN: "当前账号没有该操作的权限（或目标位于只读区域）。",
    KnowledgeErrorCode.REAL_NAME_REQUIRED: "当前账号未完成实名认证，不能执行该操作；请提示用户先完成实名认证。",
    KnowledgeErrorCode.POLICY_DENIED: "企业策略不允许该操作。",
    KnowledgeErrorCode.CONFLICT: "对象状态冲突（如位置已变化）；请重新读取后再试。",
    KnowledgeErrorCode.NAME_CONFLICT: "同一目录下已有同名文档或目录，请换个名字后重试。",
    KnowledgeErrorCode.QUOTA_EXCEEDED: "存储容量不足。",
    KnowledgeErrorCode.INVALID_ARGUMENT: "参数不符合接口要求，请检查名称、UUID 与正文长度。",
    KnowledgeErrorCode.RETRIEVE_UNSUPPORTED: (
        "服务端暂不支持段落召回（retrieve），请改用 search 检索知识库；不要换参数重试 retrieve。"
    ),
    KnowledgeErrorCode.UNAVAILABLE: "知识库服务暂不可用，请稍后重试。",
    KnowledgeErrorCode.AUTH_REQUIRED: "未登录或登录已失效，无法访问云端知识库；请提示用户重新登录。",
    KnowledgeErrorCode.PASSWORD_CHANGE_REQUIRED: f"{PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE}。",
    KnowledgeErrorCode.READ_REQUIRED: "修改前必须先在本对话里读过该文档全文（整篇 read，或按章节 / offset 分次读完所有部分），再基于读到的内容整篇提交。",
    KnowledgeErrorCode.STALE_VERSION: "文档在你读取之后已被修改；请重新 read 最新全文，合并后再提交。",
    KnowledgeErrorCode.HEADING_RESERVED: (
        "正文不能包含一级标题（#）或二级标题（##）：# 是知识库名，## 是文档名，由系统生成；"
        "请把正文里的标题改为从 ### 开始后重试。"
    ),
    KnowledgeErrorCode.SECTION_NOT_FOUND: (
        "文档里没有找到这个章节；请从括号里的现有章节中选一个，用 section_index（或原标题）读取。"
    ),
    KnowledgeErrorCode.SECTION_AMBIGUOUS: (
        "文档里有多个章节同名，无法确定要读哪一个；请从括号里的候选中选一个，用 section_index 读取。"
    ),
    KnowledgeErrorCode.APPROVAL_REQUIRED: "该写操作需要用户逐次确认，未获得有效确认，未执行。",
    KnowledgeErrorCode.DRIVE_NOT_A_FILE: "目标是目录，不是文件；目录请用 drive_list 浏览。",
    KnowledgeErrorCode.DRIVE_TOO_LARGE: "文件过大，不能直接读入对话；请改用 drive_download 下载到工作区后再处理。",
    KnowledgeErrorCode.DRIVE_PATH_DENIED: "下载目标路径不在当前工作区允许的范围内，未写入；请换一个工作区内的路径。",
    KnowledgeErrorCode.DRIVE_DOWNLOAD_FAILED: "云盘文件下载失败（网络中断、服务端出错或写入本机失败）。",
    KnowledgeErrorCode.DRIVE_REDIRECT_DENIED: (
        "云盘返回的下载地址不受信任（跳转主机不在白名单里，或不是 https），宿主已拒绝下载。"
        "这是配置问题，重试不会成功；请把错误码告诉用户，由用户或管理员处理。"
    ),
    KnowledgeErrorCode.DRIVE_DOWNLOAD_TOO_LARGE: "文件超过单次下载上限（200 MiB），不能下载到工作区；不要重试。",
    KnowledgeErrorCode.DRIVE_UPLOAD_FAILED: "上传到云盘失败（网络中断、服务端错误或读取本机文件失败）；可以稍后重试。",
    KnowledgeErrorCode.DRIVE_UPLOAD_TOO_LARGE: "本机文件超过云盘单文件上限（5 GiB），不能上传。",
    KnowledgeErrorCode.DRIVE_SOURCE_DENIED: "本机文件不在当前工作区允许的范围内，未上传；请换一个工作区内的文件。",
}

_RETRYABLE: frozenset[KnowledgeErrorCode] = frozenset(
    {
        KnowledgeErrorCode.UNAVAILABLE,
        KnowledgeErrorCode.STALE_VERSION,
        KnowledgeErrorCode.READ_REQUIRED,
        KnowledgeErrorCode.DRIVE_DOWNLOAD_FAILED,
        KnowledgeErrorCode.DRIVE_UPLOAD_FAILED,
    }
)


class KnowledgeError(Exception):
    """知识库操作的可预期失败。``detail`` 只放本地生成、不含敏感值的补充说明。"""

    def __init__(self, code: KnowledgeErrorCode, detail: str = "") -> None:
        super().__init__(code.value)
        self.code = code
        self.detail = detail

    @property
    def retryable(self) -> bool:
        return self.code in _RETRYABLE

    def public_message(self) -> str:
        text = _MESSAGES[self.code]
        if self.detail:
            text = f"{text}（{self.detail}）"
        flag = "true" if self.retryable else "false"
        return f"Error: {self.code.value}: {text} (retryable={flag})"

    def __str__(self) -> str:
        return self.public_message()
