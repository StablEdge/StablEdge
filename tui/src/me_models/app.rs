//! `/models` 的接线：命令打开浮层、按键、核心状态推送、首次启动没有服务商时直接进添加（W4b ⑦）。
//! 调宿主时浮层已从 `overlay` 里取出，调完放回去（同 `memory_panel`）。

use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::event::KeyEvent;
use serde_json::Value;

use super::core::Host;
use super::wire::{events, state};
use super::MeModels;
use crate::app::{App, Overlay};
use crate::i18n::t;
use crate::msg::RemoteError;

/// 首次启动那一下还没判出来（核心没就绪）：等核心就绪的推送再判一次。
static FIRST_RUN_PENDING: AtomicBool = AtomicBool::new(false);

impl Host for App {
    fn call(&mut self, method: &str, params: Value) -> Result<Value, RemoteError> {
        App::call(self, method, params)
    }
}

pub fn is_push(name: &str) -> bool {
    name == events::CORE_STATUS
}

impl App {
    /// `/models`（命令表已按能力过滤；宿主中途变了由这里提示不可用）。
    pub fn me_models_command(&mut self, _name: &str, _args: &str) {
        if !super::available(&self.host) {
            return self.flash(t("tui:meModels.unavailable"));
        }
        let mut panel = MeModels::new(false);
        panel.load(self);
        self.overlay = Some(Overlay::MeModels(Box::new(panel)));
    }

    /// 进对话时：还没有任何服务商就直接打开「添加服务商」；核心还没就绪就等它就绪再判。
    pub(crate) fn me_models_first_run(&mut self) {
        FIRST_RUN_PENDING.store(false, Ordering::Relaxed);
        if !super::available(&self.host) || self.overlay.is_some() {
            return;
        }
        let mut panel = MeModels::new(true);
        panel.load(self);
        if panel.wizard_shown() {
            self.overlay = Some(Overlay::MeModels(Box::new(panel)));
        } else if !panel.decided() {
            FIRST_RUN_PENDING.store(true, Ordering::Relaxed);
        }
    }

    pub(crate) fn me_models_key(&mut self, mut panel: Box<MeModels>, key: KeyEvent) {
        let (open, flash) = panel.key(key.code, self);
        if let Some(text) = flash.filter(|text| !text.is_empty()) {
            self.flash(text);
        }
        if open {
            self.overlay = Some(Overlay::MeModels(panel));
        }
    }

    /// 核心状态变了：浮层开着就刷新；首次启动还没判的，核心就绪后再判。
    pub(crate) fn on_me_core_status(&mut self, data: &Value) {
        match self.overlay.take() {
            Some(Overlay::MeModels(mut panel)) => {
                panel.core_status(data, self);
                self.overlay = Some(Overlay::MeModels(panel));
                return;
            }
            other => self.overlay = other,
        }
        let ready = data[state::FIELD].as_str() == Some(state::READY);
        if ready && FIRST_RUN_PENDING.load(Ordering::Relaxed) {
            self.me_models_first_run();
        }
    }
}
