//! Liest Noten direkt aus Nextcloud, HiDrive usw. Schreiben ist absichtlich nicht möglich.

use base64::{prelude::BASE64_STANDARD, Engine};
use reqwest::{header, redirect, Client, Method, StatusCode, Url};
use std::time::Duration;

use crate::{Error, Result};

const MAX_BYTES: usize = 30 * 1024 * 1024;
const PROPFIND: &str = r#"<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getlastmodified/><d:getcontentlength/></d:prop></d:propfind>"#;

/// Prüft Methode und Adresse
fn check(method: &str, url: &str) -> Result<(Method, Url)> {
    let method = match method {
        "GET" => Method::GET,
        "PROPFIND" => Method::from_bytes(b"PROPFIND").expect("gültiger Name"),
        _ => return Err(Error::message("Nur Lesen erlaubt")),
    };
    let url = Url::parse(url).map_err(|_| Error::message("Ungültige Adresse"))?;
    if url.scheme() != "https" {
        return Err(Error::message("Nur https-Adressen erlaubt"));
    }
    Ok((method, url))
}

/// Meldung zu Status 503. Nextcloud begründet ihn in <s:message>
fn unavailable(maintenance: bool, body: &str) -> String {
    let reason: String = body
        .split_once("<s:message>")
        .and_then(|(_, rest)| rest.split_once('<'))
        .map(|(reason, _)| reason.trim().chars().take(200).collect())
        .unwrap_or_default();
    let reason = reason
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&");
    if maintenance || reason.to_lowercase().contains("maintenance mode") {
        "Die Cloud ist gerade im Wartungsmodus".into()
    } else if reason.is_empty() {
        "Die Cloud oder der Server davor ist gerade nicht bereit (503)".into()
    } else {
        format!("Die Cloud ist gerade nicht bereit (503): {reason}")
    }
}

#[tauri::command]
pub async fn webdav(method: String, url: String, user: String, password: String) -> Result<String> {
    let (method, url) = check(&method, &url)?;
    let client = Client::builder()
        .redirect(redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| Error::message(error.to_string()))?;

    let propfind = method.as_str() == "PROPFIND";
    let mut request = client
        .request(method, url)
        .header("X-Requested-With", "XMLHttpRequest");
    if !user.is_empty() {
        request = request.basic_auth(user, Some(password));
    }
    if propfind {
        request = request
            .header("Depth", "1")
            .header(header::CONTENT_TYPE, "application/xml; charset=utf-8")
            .body(PROPFIND);
    }

    let unreachable = |_| Error::message("Cloud nicht erreichbar");
    let mut response = request.send().await.map_err(unreachable)?;
    match response.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(Error::message("Zugang abgelehnt")),
        StatusCode::NOT_FOUND => return Err(Error::message("Ordner oder Datei nicht gefunden")),
        StatusCode::SERVICE_UNAVAILABLE => {
            let maintenance = response
                .headers()
                .get("X-Nextcloud-Maintenance-Mode")
                .is_some_and(|value| value.as_bytes() == b"1");
            let mut body = Vec::new();
            while let Ok(Some(chunk)) = response.chunk().await {
                body.extend_from_slice(&chunk);
                if body.len() > 64 * 1024 {
                    break;
                }
            }
            return Err(Error::message(unavailable(maintenance, &String::from_utf8_lossy(&body))));
        }
        status if !status.is_success() => {
            return Err(Error::message(format!("Die Cloud antwortet mit Status {}", status.as_u16())))
        }
        _ => {}
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(unreachable)? {
        if body.len() + chunk.len() > MAX_BYTES {
            return Err(Error::message("Datei ist zu groß"));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(BASE64_STANDARD.encode(body))
}

#[cfg(test)]
mod tests {
    use super::{check, unavailable};

    #[test]
    fn explains_503() {
        assert!(unavailable(true, "").contains("Wartungsmodus"));
        assert!(unavailable(false, "<s:message>System in maintenance mode.</s:message>").contains("Wartungsmodus"));
        assert!(unavailable(false, "<s:message>LDAP &amp; DB</s:message>").ends_with("(503): LDAP & DB"));
        assert!(unavailable(false, "<html>nginx</html>").contains("Server davor"));
    }

    #[test]
    fn only_reading_over_https() {
        assert!(check("GET", "https://cloud.example/a.mxl").is_ok());
        assert!(check("PROPFIND", "https://cloud.example/").is_ok());
        for method in ["PUT", "DELETE", "MOVE", "get", ""] {
            assert!(check(method, "https://cloud.example/").is_err());
        }
        assert!(check("GET", "http://cloud.example/").is_err());
        assert!(check("GET", "file:///etc/passwd").is_err());
    }
}
