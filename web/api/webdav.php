<?php
/**
 * Reicht Anfragen an eine Cloud (WebDAV) weiter, für die Web-Version.
 *
 * Browser dürfen Nextcloud, HiDrive usw. nicht direkt ansprechen (CORS). Diese Datei reicht die
 * Anfrage weiter. Sie speichert nichts und protokolliert keine Zugangsdaten. Endgültig löschen kann sie
 * absichtlich nur im Papierkorb von MusicTrack. Überschrieben wird nur eine bekannte Fassung.
 *
 * POST mit den Kopfzeilen
 *   X-Dav-Method: PROPFIND | GET | PUT | MKCOL | MOVE | DELETE
 *   X-Dav-Url:    https://…
 *   X-Dav-Auth:   base64(Nutzer:Passwort)   (optional)
 *   X-Dav-Etag:   nur PUT: Fassung, die ersetzt werden darf. Fehlt sie, darf es die Datei noch nicht geben
 *   X-Dav-Target: nur MOVE: neue Adresse auf demselben Server
 * Bei PUT ist der Inhalt der Anfrage die Datei, die Antwort ist das neue ETag.
 */
declare(strict_types=1);

const MAX_BYTES = 30 * 1024 * 1024;
const TIMEOUT_SECONDS = 40;

header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function fail(int $status, string $message): never {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => $message], JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

// Nur die eigene Seite. Eigene Kopfzeilen kann eine fremde Seite ohne CORS-Freigabe nicht setzen.
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail(405, 'Nur POST erlaubt');
if (!in_array($_SERVER['HTTP_SEC_FETCH_SITE'] ?? 'same-origin', ['same-origin'], true)) fail(403, 'Fremde Seite');

$method = $_SERVER['HTTP_X_DAV_METHOD'] ?? '';
if (!in_array($method, ['PROPFIND', 'GET', 'PUT', 'MKCOL', 'MOVE', 'DELETE'], true)) fail(400, 'Nicht erlaubt');
$isWriting = !in_array($method, ['PROPFIND', 'GET'], true);

$url = $_SERVER['HTTP_X_DAV_URL'] ?? '';
$parts = parse_url($url);
if (!$parts || ($parts['scheme'] ?? '') !== 'https' || empty($parts['host'])) fail(400, 'Nur https-Adressen erlaubt');
if (isset($parts['user']) || isset($parts['pass'])) fail(400, 'Zugangsdaten gehören nicht in die Adresse');
if (($parts['port'] ?? 443) !== 443) fail(400, 'Nur der normale https-Port ist erlaubt');
if (preg_match('/[\x00-\x20\x7f]/', $url)) fail(400, 'Ungültige Adresse');

// Nur ein einzelner Eintrag direkt im Papierkorb
if ($method === 'DELETE' && (!preg_match('~/\.mtrack/Papierkorb/([^/]+)$~', $parts['path'] ?? '', $match)
    || preg_match('~^\.+$|[/\\\\]~', rawurldecode($match[1])) || isset($parts['query']))) fail(400, 'Nicht erlaubt');

$target = $_SERVER['HTTP_X_DAV_TARGET'] ?? '';
if ($method === 'MOVE') {
    // Die Zugangsdaten gelten nur für diesen einen Server
    $origin = 'https://' . $parts['host'] . (isset($parts['port']) ? ':443' : '') . '/';
    if (stripos($target, $origin) !== 0 || preg_match('/[\x00-\x20\x7f]/', $target)) fail(400, 'Ungültige Adresse');
}

// Keine Ziele im eigenen Netz. Die geprüfte Adresse wird für die Verbindung festgenagelt,
// damit der Name zwischen Prüfung und Abruf nicht umgebogen werden kann.
$host = trim($parts['host'], '[]');
$addresses = [];
if (filter_var($host, FILTER_VALIDATE_IP)) {
    $addresses[] = $host;
} else {
    foreach (@dns_get_record($host, DNS_A | DNS_AAAA) ?: [] as $record) {
        $addresses[] = $record['ip'] ?? $record['ipv6'] ?? '';
    }
}
$addresses = array_filter($addresses);
if (!$addresses) fail(502, 'Server nicht gefunden');
foreach ($addresses as $address) {
    if (!filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)
        || preg_match('/^(100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|23\d\.|::|64:ff9b:|2002:|ff)/i', $address)) {
        fail(403, 'Adresse liegt in einem privaten Netz');
    }
}
$pinned = array_map(fn($address) => str_contains($address, ':') ? "[$address]" : $address, $addresses);

$headers = ['X-Requested-With: XMLHttpRequest'];
$auth = base64_decode($_SERVER['HTTP_X_DAV_AUTH'] ?? '', true);
if ($auth) $headers[] = 'Authorization: Basic ' . base64_encode($auth);

$curl = curl_init($url);
curl_setopt_array($curl, [
    CURLOPT_CUSTOMREQUEST => $method,
    CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_RESOLVE => ["$host:443:" . implode(',', $pinned)],
    CURLOPT_CONNECTTIMEOUT => 10,
    CURLOPT_TIMEOUT => TIMEOUT_SECONDS,
    CURLOPT_PROXY => '',
]);
if ($method === 'PROPFIND') {
    $headers[] = 'Depth: 1';
    $headers[] = 'Content-Type: application/xml; charset=utf-8';
    curl_setopt($curl, CURLOPT_POSTFIELDS, '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getlastmodified/><d:getcontentlength/><o:fileid xmlns:o="http://owncloud.org/ns"/></d:prop></d:propfind>');
}
if ($method === 'PUT') {
    $data = file_get_contents('php://input', false, null, 0, MAX_BYTES + 1);
    if (strlen($data) > MAX_BYTES) fail(413, 'Datei ist zu groß');
    // Zu große Anfragen kommen leer an, wenn post_max_size sie abgeschnitten hat
    if (strlen($data) !== (int) ($_SERVER['CONTENT_LENGTH'] ?? 0)) fail(413, 'Datei ist zu groß');
    $etag = $_SERVER['HTTP_X_DAV_ETAG'] ?? '';
    if (preg_match('/[\x00-\x1f"\x7f]/', $etag)) fail(400, 'Nicht erlaubt');
    $headers[] = $etag === '' ? 'If-None-Match: *' : "If-Match: \"$etag\"";
    $headers[] = 'Content-Type: application/octet-stream';
    $headers[] = 'Expect:';
    curl_setopt($curl, CURLOPT_POSTFIELDS, $data);
}
if ($method === 'MOVE') array_push($headers, "Destination: $target", 'Overwrite: F');
curl_setopt($curl, CURLOPT_HTTPHEADER, $headers);

$body = '';
$tooLarge = false;
curl_setopt($curl, CURLOPT_WRITEFUNCTION, function ($curl, string $chunk) use (&$body, &$tooLarge): int {
    if (strlen($body) + strlen($chunk) > MAX_BYTES) {
        $tooLarge = true;
        return 0;
    }
    $body .= $chunk;
    return strlen($chunk);
});

$maintenance = false;
$newEtag = '';
curl_setopt($curl, CURLOPT_HEADERFUNCTION, function ($curl, string $line) use (&$maintenance, &$newEtag): int {
    if (preg_match('/^X-Nextcloud-Maintenance-Mode:\s*1/i', $line)) $maintenance = true;
    // Das ETag von Nextcloud selbst (OC-ETag) geht vor, der Webserver davor hängt an seines manchmal etwas an
    if (preg_match('/^(OC-)?ETag:\s*(?:W\/)?"?([^"\r\n]+?)(?:-gzip)?"?\s*$/i', $line, $match) && ($newEtag === '' || $match[1] !== '')) $newEtag = $match[2];
    return strlen($line);
});

$ok = curl_exec($curl);
$status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
if ($tooLarge) fail(413, 'Datei ist zu groß');
if (!$ok) fail(502, 'Cloud nicht erreichbar');
if ($isWriting && $status === 403) fail(403, 'Keine Berechtigung zum Schreiben');
if ($status === 401 || $status === 403) fail(401, 'Zugang abgelehnt');
if ($status === 404) fail(404, 'Ordner oder Datei nicht gefunden');
if ($status === 405 && $method === 'MKCOL') fail(405, 'Gibt es schon');
if ($status === 409) fail(409, 'Der Ordner darüber fehlt');
if ($status === 412) fail(412, 'Datei wurde inzwischen geändert');
if ($status === 423) fail(423, 'Datei ist gerade gesperrt');
if ($status === 507) fail(507, 'In der Cloud ist kein Platz mehr');
if ($status === 503) {
    // Nextcloud begründet den Fehler in <s:message>
    $reason = preg_match('~<s:message>([^<]{1,200})~', $body, $match) ? trim(html_entity_decode($match[1], ENT_QUOTES | ENT_XML1, 'UTF-8')) : '';
    if ($maintenance || stripos($reason, 'maintenance mode') !== false) fail(502, 'Die Cloud ist gerade im Wartungsmodus');
    fail(502, $reason !== '' ? "Die Cloud ist gerade nicht bereit (503): $reason" : 'Die Cloud oder der Server davor ist gerade nicht bereit (503)');
}
if ($status < 200 || $status >= 300) fail(502, "Die Cloud antwortet mit Status $status");

// Nie als Webseite ausliefern
header('Content-Type: application/octet-stream');
header('Content-Disposition: attachment');
if ($isWriting) $body = $newEtag;
header('Content-Length: ' . strlen($body));
echo $body;
