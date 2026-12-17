use super::generated_outbound::ChannelOutboundRequest;
use std::collections::HashMap;

pub const CHANNEL_DELIVERY_DUPLICATE: &str = "CHANNEL_DELIVERY_DUPLICATE";
pub const CHANNEL_REQUEST_DUPLICATE: &str = "CHANNEL_REQUEST_DUPLICATE";
const MAX_LEDGER_ENTRIES: usize = 4096;

#[derive(Default)]
pub struct DeliveryLedger {
    delivery_to_request: HashMap<String, String>,
    request_to_delivery: HashMap<String, String>,
}

impl DeliveryLedger {
    pub fn reserve(&mut self, request: &ChannelOutboundRequest) -> Result<(), &'static str> {
        if self.delivery_to_request.contains_key(&request.delivery_id) {
            return Err(CHANNEL_DELIVERY_DUPLICATE);
        }
        if self.request_to_delivery.contains_key(&request.request_id) {
            return Err(CHANNEL_REQUEST_DUPLICATE);
        }
        if self.delivery_to_request.len() >= MAX_LEDGER_ENTRIES {
            self.delivery_to_request.clear();
            self.request_to_delivery.clear();
        }
        self.delivery_to_request
            .insert(request.delivery_id.clone(), request.request_id.clone());
        self.request_to_delivery
            .insert(request.request_id.clone(), request.delivery_id.clone());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::generated_outbound::{
        ChannelOperation, ChannelOutboundRequest, ChannelProvider,
    };

    fn request(delivery: &str, request: &str) -> ChannelOutboundRequest {
        ChannelOutboundRequest {
            schema_version: 1,
            delivery_id: delivery.into(),
            request_id: request.into(),
            provider: ChannelProvider::Webhook,
            account_id: "account".into(),
            peer: serde_json::json!({"id": "peer"}),
            operation: ChannelOperation::Send,
            message: serde_json::json!({"text": "hello"}),
            attachment_refs: Vec::new(),
            reply_target: serde_json::json!({}),
        }
    }

    #[test]
    fn deduplicates_delivery_and_request_ids_independently() {
        let mut ledger = DeliveryLedger::default();
        ledger
            .reserve(&request("d1", "r1"))
            .expect("first reservation");
        assert_eq!(
            ledger.reserve(&request("d1", "r2")),
            Err(CHANNEL_DELIVERY_DUPLICATE)
        );
        assert_eq!(
            ledger.reserve(&request("d2", "r1")),
            Err(CHANNEL_REQUEST_DUPLICATE)
        );
    }
}
