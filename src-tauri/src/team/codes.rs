//! Agent Team 宿主命令的错误码，前端按码给出对应提示。

pub const TEAM_STORE_FAILED: &str = "TEAM_STORE_FAILED";
pub const TEAM_INVALID_INPUT: &str = "TEAM_INVALID_INPUT";
pub const TEAM_NAME_REQUIRED: &str = "TEAM_NAME_REQUIRED";
pub const TEAM_TEXT_TOO_LONG: &str = "TEAM_TEXT_TOO_LONG";
pub const TEAM_TOOL_NOT_ALLOWED: &str = "TEAM_TOOL_NOT_ALLOWED";
pub const TEAM_ROLE_NOT_FOUND: &str = "TEAM_ROLE_NOT_FOUND";
pub const TEAM_NOT_FOUND: &str = "TEAM_NOT_FOUND";
pub const TEAM_TOO_LARGE: &str = "TEAM_TOO_LARGE";
pub const TEAM_TOO_SMALL: &str = "TEAM_TOO_SMALL";
pub const TEAM_LEAD_IN_MEMBERS: &str = "TEAM_LEAD_IN_MEMBERS";
pub const TEAM_DUPLICATE_MEMBER: &str = "TEAM_DUPLICATE_MEMBER";
pub const TEAM_BUDGET_OUT_OF_RANGE: &str = "TEAM_BUDGET_OUT_OF_RANGE";
pub const TEAM_HAS_CONVERSATIONS: &str = "TEAM_HAS_CONVERSATIONS";
pub const TEAM_CONVERSATION_NOT_FOUND: &str = "TEAM_CONVERSATION_NOT_FOUND";
pub const TEAM_CONVERSATION_CONFLICT: &str = "TEAM_CONVERSATION_CONFLICT";
pub const TEAM_MEMBER_NOT_FOUND: &str = "TEAM_MEMBER_NOT_FOUND";
pub const TEAM_ROLE_NOT_IN_TEAM: &str = "TEAM_ROLE_NOT_IN_TEAM";
pub const TEAM_ROLE_MEMORY_FULL: &str = "TEAM_ROLE_MEMORY_FULL";
pub const TEAM_ROLE_MEMORY_NOT_FOUND: &str = "TEAM_ROLE_MEMORY_NOT_FOUND";
pub const TEAM_ROLE_MEMORY_CONFLICT: &str = "TEAM_ROLE_MEMORY_CONFLICT";
pub const TEAM_CONVERSATION_BUSY: &str = "TEAM_CONVERSATION_BUSY";
pub const TEAM_WORKSPACE_NOT_FOUND: &str = "TEAM_WORKSPACE_NOT_FOUND";
pub const TEAM_TASK_NOT_FOUND: &str = "TEAM_TASK_NOT_FOUND";
pub const TEAM_TASK_STATE: &str = "TEAM_TASK_STATE";
pub const TEAM_TASK_MEMBER_BUSY: &str = "TEAM_TASK_MEMBER_BUSY";
pub const TEAM_EXPERIENCE_NOT_FOUND: &str = "TEAM_EXPERIENCE_NOT_FOUND";
pub const TEAM_KNOWLEDGE_TOO_LARGE: &str = "TEAM_KNOWLEDGE_TOO_LARGE";
pub const TEAM_KNOWLEDGE_FULL: &str = "TEAM_KNOWLEDGE_FULL";
pub const TEAM_KNOWLEDGE_NOT_FOUND: &str = "TEAM_KNOWLEDGE_NOT_FOUND";

/// 校验或存取失败：`code` 取上面的常量，`message` 给日志与兜底提示。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TeamError {
    pub code: &'static str,
    pub message: String,
}

impl TeamError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn store(error: rusqlite::Error) -> Self {
        Self::new(TEAM_STORE_FAILED, format!("读写团队库失败：{error}"))
    }
}

impl std::fmt::Display for TeamError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl From<rusqlite::Error> for TeamError {
    fn from(error: rusqlite::Error) -> Self {
        Self::store(error)
    }
}
