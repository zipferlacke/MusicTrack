//! Hülle um die Webseite. Alles Sichtbare kommt von dort, hier stehen nur
//! Fenster, Mikrofon-Freigabe und das Plugin für Bluetooth, Cloud und Teilen.

use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

const HOST: &str = "app.wuefl.de";
const PATH: &str = "/musicTrack/";

/// Im Fenster bleibt nur die eigene Seite, alles andere öffnet der normale Browser.
fn is_own_page(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" | "blob" => true,
        // So heißen die mitgelieferten Seiten unter Windows und Android
        "http" => url.host_str() == Some("tauri.localhost"),
        "https" => match url.host_str() {
            Some(HOST) => url.path().starts_with(PATH),
            host => host == Some("tauri.localhost"),
        },
        _ => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_musictrack::init())
        .setup(|app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .on_navigation(|url| {
                    let own = is_own_page(url);
                    if !own {
                        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
                    }
                    own
                });
            #[cfg(desktop)]
            let window = window
                .title("MusicTrack")
                .inner_size(1280.0, 860.0)
                .min_inner_size(360.0, 480.0);
            let window = window.build()?;

            #[cfg(target_os = "linux")]
            allow_microphone(&window)?;
            let _ = window;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("MusicTrack konnte nicht gestartet werden");
}

/// WebKitGTK fragt nicht selbst nach, sondern lehnt das Mikrofon ohne diese Antwort ab.
#[cfg(target_os = "linux")]
fn allow_microphone(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use webkit2gtk::{
        glib::prelude::Cast, PermissionRequestExt, SettingsExt, UserMediaPermissionRequest,
        UserMediaPermissionRequestExt, WebViewExt,
    };
    window.with_webview(|webview| {
        let view = webview.inner();
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_media_stream(true);
        }
        view.connect_permission_request(|view, request| {
            let own = view
                .uri()
                .and_then(|uri| Url::parse(&uri).ok())
                .is_some_and(|url| is_own_page(&url));
            match request.downcast_ref::<UserMediaPermissionRequest>() {
                Some(media) if own && media.is_for_audio_device() && !media.is_for_video_device() => {
                    media.allow();
                    true
                }
                _ => false,
            }
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_own_pages_stay_in_the_window() {
        let own = |url: &str| is_own_page(&Url::parse(url).unwrap());
        assert!(own("https://app.wuefl.de/musicTrack/app.html"));
        assert!(own("http://tauri.localhost/index.html"));
        assert!(own("tauri://localhost/index.html"));
        assert!(!own("https://app.wuefl.de/andere-app/"));
        assert!(!own("https://app.wuefl.de/musicTrack/../andere-app/"));
        assert!(!own("https://app.wuefl.de.example.com/musicTrack/"));
        assert!(!own("http://app.wuefl.de/musicTrack/"));
        assert!(!own("https://paypal.me/wuefl"));
    }
}
