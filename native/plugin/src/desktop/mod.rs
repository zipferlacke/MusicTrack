use base64::{prelude::BASE64_STANDARD, Engine};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

use crate::{Error, Result};

pub mod bluetooth;

/// Freier Dateiname im Ordner, nur der reine Name zählt
fn free_path(folder: &Path, name: &str) -> Result<PathBuf> {
    let name = Path::new(name)
        .file_name()
        .filter(|name| !name.is_empty())
        .ok_or_else(|| Error::message("Ungültiger Dateiname"))?;
    let name = Path::new(name);
    let stem = name.file_stem().unwrap_or_default().to_string_lossy();
    let extension = name.extension().map(|text| format!(".{}", text.to_string_lossy())).unwrap_or_default();
    let mut path = folder.join(name);
    let mut number = 2;
    while path.exists() {
        path = folder.join(format!("{stem} ({number}){extension}"));
        number += 1;
    }
    Ok(path)
}

/// Ein Teilen-Menü gibt es nicht auf jedem PC, deshalb landet das Stück in den Downloads.
#[tauri::command]
pub async fn share_file<R: Runtime>(app: AppHandle<R>, name: String, data: String) -> Result<String> {
    let bytes = BASE64_STANDARD.decode(data).map_err(|_| Error::message("Ungültige Datei"))?;
    let folder = app.path().download_dir().map_err(|_| Error::message("Kein Download-Ordner gefunden"))?;
    std::fs::create_dir_all(&folder)?;
    std::fs::write(free_path(&folder, &name)?, bytes)?;
    Ok("downloaded".into())
}

/// Auf dem PC wird nichts an die App geteilt, die Antwort sieht aber aus wie auf Android.
#[tauri::command]
pub async fn take_shared() -> Value {
    json!({ "files": [] })
}

#[cfg(test)]
mod tests {
    use super::free_path;

    #[test]
    fn stays_in_folder_and_never_overwrites() {
        let folder = std::env::temp_dir().join(format!("musictrack-test-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        assert_eq!(free_path(&folder, "../../Air.mei").unwrap(), folder.join("Air.mei"));
        std::fs::write(folder.join("Air.mei"), "").unwrap();
        assert_eq!(free_path(&folder, "Air.mei").unwrap(), folder.join("Air (2).mei"));
        assert!(free_path(&folder, "..").is_err());
        std::fs::remove_dir_all(folder).unwrap();
    }
}
