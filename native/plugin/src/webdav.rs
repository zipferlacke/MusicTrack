//! Spricht direkt mit Nextcloud, HiDrive usw. Endgültig löschen geht absichtlich
//! nur im Papierkorb von MusicTrack. Überschrieben wird nur eine bekannte Fassung.

use base64::{prelude::BASE64_STANDARD, Engine};
use reqwest::{header, redirect, Client, Method, StatusCode, Url};
use std::time::Duration;

use crate::{Error, Result};

const MAX_BYTES: usize = 30 * 1024 * 1024;
const PROPFIND: &str = r#"<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getlastmodified/><d:getcontentlength/><o:fileid xmlns:o="http://owncloud.org/ns"/></d:prop></d:propfind>"#;

/// Nur ein einzelner Eintrag direkt im Papierkorb. `Url` hat „..“ da schon aufgelöst
fn is_in_trash(url: &Url) -> bool {
    let Some((_, name)) = url.path().split_once("/.mtrack/Papierkorb/") else {
        return false;
    };
    let lower = name.to_lowercase();
    !name.is_empty() && !name.contains('/') && !lower.contains("%2f") && !lower.contains("%5c") && url.query().is_none()
}

/// Prüft Methode und Adresse
fn check(method: &str, url: &str) -> Result<(Method, Url)> {
    let method = match method {
        "GET" => Method::GET,
        "PROPFIND" => Method::from_bytes(b"PROPFIND").expect("gültiger Name"),
        "PUT" => Method::PUT,
        "DELETE" => Method::DELETE,
        "MKCOL" => Method::from_bytes(b"MKCOL").expect("gültiger Name"),
        "MOVE" => Method::from_bytes(b"MOVE").expect("gültiger Name"),
        _ => return Err(Error::message("Nicht erlaubt")),
    };
    let url = Url::parse(url).map_err(|_| Error::message("Ungültige Adresse"))?;
    if url.scheme() != "https" {
        return Err(Error::message("Nur https-Adressen erlaubt"));
    }
    if method == Method::DELETE && !is_in_trash(&url) {
        return Err(Error::message("Nicht erlaubt"));
    }
    Ok((method, url))
}

/// ETag ohne Anführungszeichen und ohne das, was ein Webserver davor manchmal anhängt
fn clean_etag(etag: &str) -> &str {
    let etag = etag.trim().trim_start_matches("W/").trim_matches('"');
    etag.strip_suffix("-gzip").unwrap_or(etag)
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
pub async fn webdav(
    method: String,
    url: String,
    user: String,
    password: String,
    body: Option<String>,
    etag: Option<String>,
    target: Option<String>,
) -> Result<String> {
    let (method, url) = check(&method, &url)?;
    let is_writing = !matches!(method.as_str(), "GET" | "PROPFIND");
    let client = Client::builder()
        .redirect(redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| Error::message(error.to_string()))?;

    let propfind = method.as_str() == "PROPFIND";
    let is_put = method == Method::PUT;
    let is_mkcol = method.as_str() == "MKCOL";
    let is_move = method.as_str() == "MOVE";
    let target = if is_move {
        let target = Url::parse(&target.unwrap_or_default()).map_err(|_| Error::message("Ungültige Adresse"))?;
        // Die Zugangsdaten gelten nur für diesen einen Server
        if target.origin() != url.origin() {
            return Err(Error::message("Ungültige Adresse"));
        }
        Some(target)
    } else {
        None
    };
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
    if is_put {
        let data = BASE64_STANDARD
            .decode(body.unwrap_or_default())
            .map_err(|error| Error::message(error.to_string()))?;
        request = match etag.filter(|etag| !etag.is_empty()) {
            Some(etag) => request.header(header::IF_MATCH, format!("\"{etag}\"")),
            None => request.header(header::IF_NONE_MATCH, "*"),
        };
        request = request.header(header::CONTENT_TYPE, "application/octet-stream").body(data);
    }
    if let Some(target) = target {
        request = request.header("Destination", target.as_str()).header("Overwrite", "F");
    }

    let unreachable = |_| Error::message("Cloud nicht erreichbar");
    let mut response = request.send().await.map_err(unreachable)?;
    match response.status() {
        StatusCode::FORBIDDEN if is_writing => return Err(Error::message("Keine Berechtigung zum Schreiben")),
        StatusCode::METHOD_NOT_ALLOWED if is_mkcol => return Err(Error::message("Gibt es schon")),
        StatusCode::CONFLICT => return Err(Error::message("Der Ordner darüber fehlt")),
        StatusCode::PRECONDITION_FAILED => return Err(Error::message("Datei wurde inzwischen geändert")),
        StatusCode::LOCKED => return Err(Error::message("Datei ist gerade gesperrt")),
        StatusCode::INSUFFICIENT_STORAGE => return Err(Error::message("In der Cloud ist kein Platz mehr")),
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
    if is_writing {
        let new_etag = ["OC-ETag", "ETag"]
            .iter()
            .find_map(|name| response.headers().get(*name)?.to_str().ok())
            .map(clean_etag)
            .unwrap_or_default();
        return Ok(BASE64_STANDARD.encode(new_etag));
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
    use super::{check, clean_etag, unavailable};

    #[test]
    fn cleans_etags() {
        assert_eq!(clean_etag("\"abc-gzip\""), "abc");
        assert_eq!(clean_etag("W/\"abc\""), "abc");
        assert_eq!(clean_etag("abc"), "abc");
    }

    #[test]
    fn explains_503() {
        assert!(unavailable(true, "").contains("Wartungsmodus"));
        assert!(unavailable(false, "<s:message>System in maintenance mode.</s:message>").contains("Wartungsmodus"));
        assert!(unavailable(false, "<s:message>LDAP &amp; DB</s:message>").ends_with("(503): LDAP & DB"));
        assert!(unavailable(false, "<html>nginx</html>").contains("Server davor"));
    }

    #[test]
    fn deletes_only_in_trash() {
        assert!(check("DELETE", "https://c.example/dav/Noten/.mtrack/Papierkorb/2026-01-01%20a.mxl").is_ok());
        for path in ["Noten/a.mxl", ".mtrack/Papierkorb/", ".mtrack/Papierkorb/a/b", ".mtrack/Papierkorb/../a", ".mtrack/Papierkorb/..", ".mtrack/Papierkorb/..%2Fa", ".mtrack/stuecke/a.json"] {
            assert!(check("DELETE", &format!("https://c.example/dav/{path}")).is_err(), "{path}");
        }
    }

    #[test]
    fn no_deleting_and_only_https() {
        assert!(check("GET", "https://cloud.example/a.mxl").is_ok());
        assert!(check("PROPFIND", "https://cloud.example/").is_ok());
        for method in ["DELETE", "PROPPATCH", "get", ""] {
            assert!(check(method, "https://cloud.example/").is_err());
        }
        assert!(check("GET", "http://cloud.example/").is_err());
        assert!(check("GET", "file:///etc/passwd").is_err());
    }
}
