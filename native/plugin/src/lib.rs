//! Was die Webseite allein nicht kann: Bluetooth-Proben anbieten, Clouds ohne Umweg lesen
//! und Dateien über das System teilen. Das Gegenstück ist `js/native.js`.
//!
//! Auf Android stehen Bluetooth und Teilen in Kotlin (`android/`). Befehle, die hier fehlen,
//! reicht Tauri dort automatisch weiter.

use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

#[cfg(desktop)]
mod desktop;
mod error;
mod webdav;

pub use error::{Error, Result};

/// Bluetooth-Kennungen, müssen zu `js/jam/bluetooth_transport.js` und `Bluetooth.kt` passen
#[cfg(any(target_os = "linux", target_os = "windows"))]
pub(crate) mod ids {
    use uuid::{uuid, Uuid};
    pub const SERVICE: Uuid = uuid!("6d757369-6374-7261-636b-000000000001");
    pub const TO_HOST: Uuid = uuid!("6d757369-6374-7261-636b-000000000002");
    pub const FROM_HOST: Uuid = uuid!("6d757369-6374-7261-636b-000000000003");
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    let builder = Builder::new("musictrack");

    #[cfg(desktop)]
    let builder = builder
        .invoke_handler(tauri::generate_handler![
            webdav::webdav,
            desktop::share_file,
            desktop::take_shared,
            desktop::bluetooth::host_start,
            desktop::bluetooth::host_send,
            desktop::bluetooth::scan_start,
            desktop::bluetooth::scan_stop,
            desktop::bluetooth::client_connect,
            desktop::bluetooth::client_send,
            desktop::bluetooth::bluetooth_stop,
        ])
        .setup(|app, _api| {
            use tauri::Manager;
            app.manage(desktop::bluetooth::State::default());
            Ok(())
        });

    #[cfg(mobile)]
    let builder = builder
        .invoke_handler(tauri::generate_handler![webdav::webdav])
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _api.register_android_plugin("de.wuefl.musictrack", "MusicTrackPlugin")?;
            Ok(())
        });

    builder.build()
}
