//! Probenleiter unter Windows

use ble_peripheral_rust::{
    gatt::{
        characteristic::Characteristic,
        peripheral_event::{PeripheralEvent, ReadRequestResponse, RequestResponse, WriteRequestResponse},
        properties::{AttributePermission, CharacteristicProperty},
        service::Service,
    },
    Peripheral, PeripheralImpl,
};
use serde_json::json;
use std::time::Duration;
use tauri::async_runtime::JoinHandle;
use tokio::sync::mpsc;

use super::{send_data, Events};
use crate::{ids, Error, Result};

pub struct Host {
    peripheral: Peripheral,
    task: JoinHandle<()>,
}

impl Host {
    pub async fn start(events: Events) -> Result<Self> {
        let (sender, mut receiver) = mpsc::channel(256);
        let mut peripheral = Peripheral::new(sender).await.map_err(Error::bluetooth)?;

        let mut tries = 0;
        while !peripheral.is_powered().await.map_err(Error::bluetooth)? {
            tries += 1;
            if tries > 20 {
                return Err(Error::message("Bluetooth ist ausgeschaltet."));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        let task = tauri::async_runtime::spawn(async move {
            while let Some(event) = receiver.recv().await {
                match event {
                    PeripheralEvent::WriteRequest { request, value, responder, .. } => {
                        send_data(&events, &request.client, &value);
                        let _ = responder.send(WriteRequestResponse { response: RequestResponse::Success });
                    }
                    PeripheralEvent::ReadRequest { responder, .. } => {
                        let _ = responder.send(ReadRequestResponse {
                            value: Vec::new(),
                            response: RequestResponse::RequestNotSupported,
                        });
                    }
                    PeripheralEvent::CharacteristicSubscriptionUpdate { request, subscribed: false } => {
                        let _ = events.send(json!({ "type": "left", "peer": request.client }));
                    }
                    PeripheralEvent::StateUpdate { is_powered: false } => {
                        let _ = events.send(json!({ "type": "stopped" }));
                    }
                    _ => {}
                }
            }
        });

        let service = Service {
            uuid: ids::SERVICE,
            primary: true,
            characteristics: vec![
                Characteristic {
                    uuid: ids::TO_HOST,
                    properties: vec![CharacteristicProperty::Write, CharacteristicProperty::WriteWithoutResponse],
                    permissions: vec![AttributePermission::Writeable],
                    ..Default::default()
                },
                Characteristic {
                    uuid: ids::FROM_HOST,
                    properties: vec![CharacteristicProperty::Notify],
                    permissions: vec![AttributePermission::Readable],
                    ..Default::default()
                },
            ],
        };
        let mut host = Self { peripheral, task };
        let started = async {
            host.peripheral.add_service(&service).await?;
            host.peripheral.start_advertising("MusicTrack", &[ids::SERVICE]).await
        }
        .await;
        if let Err(error) = started {
            host.stop().await;
            return Err(Error::bluetooth(error));
        }
        Ok(host)
    }

    pub async fn send(&mut self, data: Vec<u8>) -> Result<()> {
        self.peripheral.update_characteristic(ids::FROM_HOST, data).await.map_err(Error::bluetooth)
    }

    pub async fn stop(mut self) {
        let _ = self.peripheral.stop_advertising().await;
        self.task.abort();
    }
}
