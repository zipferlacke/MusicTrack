//! Was die Webseite allein nicht kann: Clouds ohne Umweg lesen und Dateien
//! über das System teilen. Das Gegenstück ist `js/native.js`.
//!
//! Auf Android steht das Teilen in Kotlin (`android/`). Befehle, die hier fehlen,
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

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    let builder = Builder::new("musictrack");

    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        webdav::webdav,
        desktop::share_file,
        desktop::take_shared,
    ]);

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
