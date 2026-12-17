//! 同事卡手机确认的测试辅助：登记表测试和宿主处理测试共用的卡片、收件人与账号作用域。
use crate::mobile::colleague_confirm_card::{
    MobileColleagueCard, MobileColleagueKind, MobileColleagueRecipient,
    MobileColleagueRecipientState as RecipientState, MobileColleagueTask,
};
use crate::state::AccountScopeToken;

pub(crate) fn scope() -> AccountScopeToken {
    AccountScopeToken {
        auth_tenant_id: "t".into(),
        principal_key: "p".into(),
        storage_tenant_key: "st".into(),
        storage_user_key: "su".into(),
        generation: 1,
    }
}

pub(crate) fn recipient(name: &str, state: RecipientState) -> MobileColleagueRecipient {
    MobileColleagueRecipient {
        name: name.into(),
        uuid: (state == RecipientState::Ok).then(|| format!("uuid-{name}")),
        state,
    }
}

pub(crate) fn card(need_id: &str, kind: MobileColleagueKind) -> MobileColleagueCard {
    let dispatch = kind == MobileColleagueKind::TaskDispatchConfirm;
    MobileColleagueCard {
        need_id: need_id.into(),
        conversation_id: "thread-1".into(),
        kind,
        title: "转给同事".into(),
        recipients: vec![recipient("张三", RecipientState::Ok)],
        preview: if dispatch {
            String::new()
        } else {
            "预览".into()
        },
        note: (!dispatch).then(|| "麻烦看下".into()),
        task: dispatch.then(|| MobileColleagueTask {
            title: "整理报表".into(),
            description: "本周".into(),
            due_at: None,
        }),
        expires_at: None,
    }
}
