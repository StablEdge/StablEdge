//! 内嵌浏览器「保存到工作区」右键菜单的共享规格。
//!
//! Windows 原生菜单（WebView2）与非 Windows 注入式菜单（WKWebView 等）都从本模块取
//! 菜单项含义和文案，避免平台实现各自维护字面量后产生漂移。

/// 右键保存菜单的目标类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrowserSaveMenuTarget {
    Image,
    Link,
    Page,
}

/// 一个右键保存菜单项的稳定规格。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BrowserSaveMenuItemSpec {
    pub target: BrowserSaveMenuTarget,
    pub label: &'static str,
}

/// 菜单项文案「保存图片到工作区」。
pub const MENU_LABEL_SAVE_IMAGE: &str = "保存图片到工作区";

/// 菜单项文案「保存链接网页到工作区」。
pub const MENU_LABEL_SAVE_LINK: &str = "保存链接网页到工作区";

/// 菜单项文案「保存当前网页到工作区」。
pub const MENU_LABEL_SAVE_PAGE: &str = "保存当前网页到工作区";

const SAVE_MENU_ITEM_SPECS: [BrowserSaveMenuItemSpec; 3] = [
    BrowserSaveMenuItemSpec {
        target: BrowserSaveMenuTarget::Image,
        label: MENU_LABEL_SAVE_IMAGE,
    },
    BrowserSaveMenuItemSpec {
        target: BrowserSaveMenuTarget::Link,
        label: MENU_LABEL_SAVE_LINK,
    },
    BrowserSaveMenuItemSpec {
        target: BrowserSaveMenuTarget::Page,
        label: MENU_LABEL_SAVE_PAGE,
    },
];

pub fn save_menu_item_specs() -> &'static [BrowserSaveMenuItemSpec] {
    &SAVE_MENU_ITEM_SPECS
}

pub fn menu_label(target: BrowserSaveMenuTarget) -> &'static str {
    save_menu_item_specs()
        .iter()
        .find(|spec| spec.target == target)
        .map(|spec| spec.label)
        .expect("browser save menu target must have a label")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_menu_specs_lock_labels_and_targets() {
        assert_eq!(
            save_menu_item_specs(),
            &[
                BrowserSaveMenuItemSpec {
                    target: BrowserSaveMenuTarget::Image,
                    label: MENU_LABEL_SAVE_IMAGE,
                },
                BrowserSaveMenuItemSpec {
                    target: BrowserSaveMenuTarget::Link,
                    label: MENU_LABEL_SAVE_LINK,
                },
                BrowserSaveMenuItemSpec {
                    target: BrowserSaveMenuTarget::Page,
                    label: MENU_LABEL_SAVE_PAGE,
                },
            ]
        );
    }
}
