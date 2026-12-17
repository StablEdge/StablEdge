use super::*;

#[test]
fn plain_talk_is_never_taken_for_a_command() {
    // 对面是人在打字。这些都必须原样进 agent——认错一条正常消息（用户等来一句
    // "没有这个命令"）比漏认一条命令难解释得多。
    assert!(parse("你好").is_none());
    assert!(parse("这个 !new 是什么意思").is_none(), "命令必须在行首");
    assert!(parse("!这是什么").is_none(), "! 后不是 ASCII 命令名");
    assert!(parse("!!!").is_none());
    assert!(parse("!").is_none());
    assert!(
        parse("!你好世界这是一整段以叹号开头的话").is_none(),
        "整段话恰好以 ! 开头也不算命令"
    );
}

#[test]
fn command_name_is_case_insensitive_and_args_are_trimmed() {
    // IM 输入法会把行首字母自动大写，`!New` 打不出来会像坏了。
    assert_eq!(parse("!NEW"), Some(Command::New));
    assert_eq!(parse("  !new  "), Some(Command::New));
    assert_eq!(
        parse("!model  gpt-5-high "),
        Some(Command::Model("gpt-5-high"))
    );
}

#[test]
fn a_full_width_bang_works_like_the_ascii_one() {
    assert_eq!(parse("！new"), Some(Command::New));
    assert_eq!(parse("！p 2"), Some(Command::QuickPlugin("2")));
    // 全角空格也是空白：中文输入法下序号前那个空格常是它。
    assert_eq!(parse("！m\u{3000}3"), Some(Command::Model("3")));
    assert_eq!(parse("！n"), Some(Command::New));
}

#[test]
fn short_forms_mean_the_same_as_the_long_ones() {
    assert_eq!(parse("!h"), Some(Command::Help));
    assert_eq!(parse("!n"), Some(Command::New));
    assert_eq!(parse("!m"), Some(Command::Model("")));
    assert_eq!(parse("!m 2"), Some(Command::Model("2")));
    // 旧短语 `!ms` 已改成 `!m`，不再当命令。
    assert_eq!(parse("!ms"), None);
    assert_eq!(parse("!p"), Some(Command::Plugins));
    assert_eq!(parse("!p com.demo"), Some(Command::QuickPlugin("com.demo")));
    assert_eq!(parse("!plugin use 2"), Some(Command::Plugin("use 2")));
}

#[test]
fn anything_that_is_not_exactly_a_command_goes_to_the_agent() {
    // 名字不认识：`!important 明天开会` 是一句话，不是写错的命令。
    assert_eq!(parse("!nwe"), None);
    assert_eq!(parse("!important 明天开会"), None);
    // 名字认识但多带了话：命令得单独成一条消息。
    assert_eq!(parse("!h 这个报错怎么看"), None);
    assert_eq!(parse("!new 帮我写个脚本"), None);
    assert_eq!(parse("!m 哪个模型最快"), None);
    assert_eq!(parse("!n 帮我写个脚本"), None);
    assert_eq!(parse("!p 是什么意思"), None);
    // 短语与完整写法不混用。
    assert_eq!(parse("!p use 2"), None);
    assert_eq!(parse("!plugin 2"), None);
    assert_eq!(parse("!plugin use"), None);
    assert_eq!(parse("!plugin use 2 3"), None);
    // 参数缺了或不是那条命令要的形状。
    assert_eq!(parse("!use"), None);
    assert_eq!(parse("!use 上一条"), None);
    assert_eq!(parse("!call demo main"), None);
}

#[test]
fn listing_treats_an_empty_catalog_as_unknown_not_as_none_available() {
    // 问不到清单时说成"没有可用模型"会把用户引向错误的排查方向。
    let empty = listing(&[], None);
    assert!(empty.contains("目录当前不可用"));
    assert!(empty.contains("暂不能切换"));
    assert!(!empty.contains("直接给"));
    assert!(!empty.contains("1. "), "没有清单就不该编出任何一条序号");
}

#[test]
fn the_listing_numbers_every_model_and_points_at_the_current_one() {
    // 序号是 `!model <序号>` 的唯一凭据，所以必须逐条编号；标出当前那条是为了让"换成
    // 哪个"有参照——否则用户得先记住自己上次敲了什么。
    let available = ["a".to_owned(), "b".to_owned(), "c".to_owned()];
    let text = listing(&available, Some("b"));
    assert!(text.contains("1. `a`"));
    assert!(text.contains("2. `b`  ← 当前"));
    assert!(text.contains("3. `c`"));
    assert_eq!(text.matches("← 当前").count(), 1);
    // 对话没指定过模型时不该有任何一条被标成当前。
    assert!(!listing(&available, None).contains("← 当前"));
}

#[test]
fn a_bare_number_means_a_position_and_anything_else_means_a_key() {
    let available = ["alpha".to_owned(), "beta".to_owned()];
    assert!(matches!(choose("2", &available), Choice::Key("beta")));
    assert!(matches!(choose("alpha", &available), Choice::Key("alpha")));
    // 序号越界与不存在的 key 是两种错，回执也该不一样。
    assert!(matches!(choose("3", &available), Choice::NoSuchPosition));
    assert!(matches!(choose("0", &available), Choice::NoSuchPosition));
    assert!(matches!(choose("gamma", &available), Choice::NoSuchKey));
}

#[test]
fn without_a_catalog_every_model_choice_fails_closed() {
    // 授权目录不可用时，字符串 key 同样无法证明当前获准，不能靠猜测写入。
    assert!(matches!(choose("gpt-5", &[]), Choice::CatalogUnavailable));
    assert!(matches!(choose("2", &[]), Choice::CatalogUnavailable));
}

#[test]
fn auto_is_never_accepted_as_a_model_key() {
    assert!(matches!(choose("auto", &[]), Choice::ModelRequired));
    assert!(matches!(
        choose("AUTO", &["auto".to_owned()]),
        Choice::ModelRequired
    ));
}

#[test]
fn only_a_real_position_switches_conversations() {
    assert_eq!(wanted_index(" 2 "), Some(2));
    // 0 与负数不是清单上的位置；空参数与自然语言同理——猜一条对话切过去比回用法危险。
    assert_eq!(wanted_index("0"), None);
    assert_eq!(wanted_index("-1"), None);
    assert_eq!(wanted_index(""), None);
    assert_eq!(wanted_index("上一条"), None);
    assert_eq!(wanted_index("2 3"), None);
}

#[test]
fn listing_caps_a_long_catalog_without_making_the_rest_unreachable() {
    let many: Vec<String> = (0..MODEL_LIST_LIMIT + 5)
        .map(|n| format!("m{n}"))
        .collect::<Vec<_>>();
    let text = listing(&many, None);
    assert!(text.contains("还有 5 个没列出"), "截断了就要说明还有更多");
    assert!(text.contains(&format!("{MODEL_LIST_LIMIT}. `m{}`", MODEL_LIST_LIMIT - 1)));
    assert!(!text.contains(&format!("{}. ", MODEL_LIST_LIMIT + 1)));
    // 序号解析走完整清单，所以列不出来的那几个仍然选得到——只是得知道自己在选什么。
    assert!(matches!(
        choose(&(MODEL_LIST_LIMIT + 3).to_string(), &many),
        Choice::Key(_)
    ));
}
