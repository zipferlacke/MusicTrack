//! Bluetooth Low Energy auf dem PC. Der Probenleiter ist ein Gerät mit einem Dienst und zwei
//! Merkmalen (hin und zurück), die Mitspieler verbinden sich damit. Pakete und Protokoll macht
//! die Webseite, hier werden nur Bytes durchgereicht.

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
compile_error!("Bluetooth-Proben gibt es am PC bisher für Linux und Windows");

use base64::{prelude::BASE64_STANDARD, Engine};
use btleplug::{
    api::{Central, CentralEvent, Manager as _, Peripheral as _, ScanFilter, WriteType},
    platform::{Adapter, Manager, Peripheral},
};
use futures::StreamExt;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{async_runtime::JoinHandle, ipc::Channel};
use tokio::sync::Mutex;

use crate::{ids, Error, Result};

#[cfg(target_os = "linux")]
#[path = "host_linux.rs"]
mod host;
#[cfg(target_os = "windows")]
#[path = "host_windows.rs"]
mod host;

type Events = Channel<Value>;

#[derive(Default)]
pub struct State {
    host: Mutex<Option<host::Host>>,
    scan: Mutex<Option<Scan>>,
    client: Mutex<Option<Client>>,
}

struct Scan {
    adapter: Adapter,
    task: JoinHandle<()>,
}

struct Client {
    peripheral: Peripheral,
    task: JoinHandle<()>,
}

pub(crate) fn send_data(events: &Events, peer: &str, data: &[u8]) {
    let _ = events.send(json!({ "type": "data", "peer": peer, "data": BASE64_STANDARD.encode(data) }));
}

fn decode(data: &str) -> Result<Vec<u8>> {
    BASE64_STANDARD.decode(data).map_err(|_| Error::message("Ungültiges Paket"))
}

async fn adapter() -> Result<Adapter> {
    let manager = Manager::new().await.map_err(Error::bluetooth)?;
    let adapters = manager.adapters().await.map_err(Error::bluetooth)?;
    adapters
        .into_iter()
        .next()
        .ok_or_else(|| Error::message("Dieses Gerät hat kein Bluetooth oder es ist ausgeschaltet."))
}

#[tauri::command]
pub async fn host_start(state: tauri::State<'_, State>, channel: Events) -> Result<()> {
    let mut slot = state.host.lock().await;
    if let Some(old) = slot.take() {
        old.stop().await;
    }
    *slot = Some(host::Host::start(channel).await?);
    Ok(())
}

#[tauri::command]
pub async fn host_send(state: tauri::State<'_, State>, data: String) -> Result<()> {
    let mut slot = state.host.lock().await;
    let host = slot.as_mut().ok_or_else(|| Error::message("Keine Probe eröffnet"))?;
    host.send(decode(&data)?).await
}

#[tauri::command]
pub async fn scan_start(state: tauri::State<'_, State>, channel: Events) -> Result<()> {
    let mut slot = state.scan.lock().await;
    stop_scan(slot.take()).await;

    let adapter = adapter().await?;
    let mut events = adapter.events().await.map_err(Error::bluetooth)?;
    adapter
        .start_scan(ScanFilter { services: vec![ids::SERVICE] })
        .await
        .map_err(Error::bluetooth)?;

    let central = adapter.clone();
    let task = tauri::async_runtime::spawn(async move {
        while let Some(event) = events.next().await {
            let id = match event {
                CentralEvent::DeviceDiscovered(id) | CentralEvent::DeviceUpdated(id) => id,
                CentralEvent::ServicesAdvertisement { id, .. } => id,
                _ => continue,
            };
            let Ok(peripheral) = central.peripheral(&id).await else { continue };
            let Ok(Some(properties)) = peripheral.properties().await else { continue };
            // Nicht jedes System filtert zuverlässig
            if !properties.services.contains(&ids::SERVICE) {
                continue;
            }
            let _ = channel.send(json!({ "id": id.to_string(), "name": properties.local_name }));
        }
    });
    *slot = Some(Scan { adapter, task });
    Ok(())
}

async fn stop_scan(scan: Option<Scan>) {
    if let Some(scan) = scan {
        scan.task.abort();
        let _ = scan.adapter.stop_scan().await;
    }
}

#[tauri::command]
pub async fn scan_stop(state: tauri::State<'_, State>) -> Result<()> {
    stop_scan(state.scan.lock().await.take()).await;
    Ok(())
}

#[tauri::command]
pub async fn client_connect(state: tauri::State<'_, State>, device: String, channel: Events) -> Result<()> {
    let mut slot = state.client.lock().await;
    disconnect(slot.take()).await;

    let adapter = adapter().await?;
    let mut found = None;
    for peripheral in adapter.peripherals().await.map_err(Error::bluetooth)? {
        if peripheral.id().to_string() == device {
            found = Some(peripheral);
        }
    }
    let peripheral = found.ok_or_else(|| Error::message("Die Probe ist nicht mehr in der Nähe."))?;
    let mut central_events = adapter.events().await.map_err(Error::bluetooth)?;

    match tokio::time::timeout(Duration::from_secs(20), open(&peripheral)).await {
        Ok(result) => result?,
        Err(_) => {
            let _ = peripheral.disconnect().await;
            return Err(Error::message("Verbinden hat zu lange gedauert."));
        }
    }
    let mut notifications = peripheral.notifications().await.map_err(Error::bluetooth)?;

    let own_id = peripheral.id();
    let task = tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                notification = notifications.next() => match notification {
                    Some(value) if value.uuid == ids::FROM_HOST => send_data(&channel, "host", &value.value),
                    Some(_) => {}
                    None => break,
                },
                event = central_events.next() => match event {
                    Some(CentralEvent::DeviceDisconnected(id)) if id == own_id => break,
                    Some(_) => {}
                    None => break,
                },
            }
        }
        let _ = channel.send(json!({ "type": "stopped" }));
    });
    *slot = Some(Client { peripheral, task });
    Ok(())
}

async fn open(peripheral: &Peripheral) -> Result<()> {
    peripheral.connect().await.map_err(Error::bluetooth)?;
    peripheral.discover_services().await.map_err(Error::bluetooth)?;
    let output = characteristic(peripheral, ids::FROM_HOST)?;
    peripheral.subscribe(&output).await.map_err(Error::bluetooth)
}

fn characteristic(peripheral: &Peripheral, uuid: uuid::Uuid) -> Result<btleplug::api::Characteristic> {
    peripheral
        .characteristics()
        .into_iter()
        .find(|characteristic| characteristic.uuid == uuid && characteristic.service_uuid == ids::SERVICE)
        .ok_or_else(|| Error::message("Das Gerät bietet keine MusicTrack-Probe an."))
}

#[tauri::command]
pub async fn client_send(state: tauri::State<'_, State>, data: String) -> Result<()> {
    let slot = state.client.lock().await;
    let client = slot.as_ref().ok_or_else(|| Error::message("Nicht verbunden"))?;
    let input = characteristic(&client.peripheral, ids::TO_HOST)?;
    client
        .peripheral
        .write(&input, &decode(&data)?, WriteType::WithResponse)
        .await
        .map_err(Error::bluetooth)
}

async fn disconnect(client: Option<Client>) {
    if let Some(client) = client {
        client.task.abort();
        let _ = client.peripheral.disconnect().await;
    }
}

#[tauri::command]
pub async fn bluetooth_stop(state: tauri::State<'_, State>) -> Result<()> {
    stop_scan(state.scan.lock().await.take()).await;
    disconnect(state.client.lock().await.take()).await;
    if let Some(host) = state.host.lock().await.take() {
        host.stop().await;
    }
    Ok(())
}
