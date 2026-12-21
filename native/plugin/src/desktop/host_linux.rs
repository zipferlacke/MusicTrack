//! Probenleiter unter Linux, direkt über BlueZ. So bleibt die Reihenfolge der Pakete sicher.

use bluer::{
    adv::{Advertisement, AdvertisementHandle},
    gatt::local::{
        Application, ApplicationHandle, Characteristic, CharacteristicNotifier, CharacteristicNotify,
        CharacteristicNotifyMethod, CharacteristicWrite, CharacteristicWriteMethod, Service,
    },
};
use serde_json::json;
use std::sync::Arc;
use tokio::sync::Mutex;

use super::{send_data, Events};
use crate::{ids, Error, Result};

type Notifiers = Arc<Mutex<Vec<CharacteristicNotifier>>>;

pub struct Host {
    notifiers: Notifiers,
    // Beim Aufräumen verschwindet die Probe aus der Umgebung
    _application: ApplicationHandle,
    _advertisement: AdvertisementHandle,
}

impl Host {
    pub async fn start(events: Events) -> Result<Self> {
        let session = bluer::Session::new().await.map_err(Error::bluetooth)?;
        let adapter = session.default_adapter().await.map_err(Error::bluetooth)?;
        adapter.set_powered(true).await.map_err(Error::bluetooth)?;
        let notifiers = Notifiers::default();
        let subscribed = notifiers.clone();

        let application = Application {
            services: vec![Service {
                uuid: ids::SERVICE,
                primary: true,
                characteristics: vec![
                    Characteristic {
                        uuid: ids::TO_HOST,
                        write: Some(CharacteristicWrite {
                            write: true,
                            write_without_response: true,
                            method: CharacteristicWriteMethod::Fun(Box::new(move |data, request| {
                                let events = events.clone();
                                Box::pin(async move {
                                    // Drei Byte braucht Bluetooth selbst
                                    let _ = events.send(json!({ "type": "size", "size": request.mtu.saturating_sub(3) }));
                                    send_data(&events, &request.device_address.to_string(), &data);
                                    Ok(())
                                })
                            })),
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                    Characteristic {
                        uuid: ids::FROM_HOST,
                        notify: Some(CharacteristicNotify {
                            notify: true,
                            method: CharacteristicNotifyMethod::Fun(Box::new(move |notifier| {
                                let subscribed = subscribed.clone();
                                Box::pin(async move { subscribed.lock().await.push(notifier) })
                            })),
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            }],
            ..Default::default()
        };
        let application = adapter.serve_gatt_application(application).await.map_err(Error::bluetooth)?;
        let name = adapter.alias().await.unwrap_or_else(|_| "MusicTrack".into());
        let advertisement = adapter
            .advertise(Advertisement {
                service_uuids: [ids::SERVICE].into(),
                discoverable: Some(true),
                local_name: Some(name),
                ..Default::default()
            })
            .await
            .map_err(Error::bluetooth)?;
        Ok(Self { notifiers, _application: application, _advertisement: advertisement })
    }

    pub async fn send(&mut self, data: Vec<u8>) -> Result<()> {
        let mut notifiers = self.notifiers.lock().await;
        notifiers.retain(|notifier| !notifier.is_stopped());
        for notifier in notifiers.iter_mut() {
            // Wer gerade weg ist, meldet sich wieder an
            let _ = notifier.notify(data.clone()).await;
        }
        Ok(())
    }

    pub async fn stop(self) {}
}
