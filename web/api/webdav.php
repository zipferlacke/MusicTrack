<?php
/**
 * Liest Noten aus einer Cloud (WebDAV) für die Web-Version.
 *
 * Browser dürfen Nextcloud, HiDrive usw. nicht direkt ansprechen (CORS). Diese Datei reicht die
 * Anfrage weiter. Sie kann nur lesen, speichert nichts und protokolliert keine Zugangsdaten.
 *
 * POST mit den Kopfzeilen
 *   X-Dav-Method: PROPFIND | GET
 *   X-Dav-Url:    https://…
 *   X-Dav-Auth:   base64(Nutzer:Passwort)   (optional)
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
if (!in_array($method, ['PROPFIND', 'GET'], true)) fail(400, 'Nur Lesen erlaubt');

$url = $_SERVER['HTTP_X_DAV_URL'] ?? '';
$parts = parse_url($url);
if (!$parts || ($parts['scheme'] ?? '') !== 'https' || empty($parts['host'])) fail(400, 'Nur https-Adressen erlaubt');
if (isset($parts['user']) || isset($parts['pass'])) fail(400, 'Zugangsdaten gehören nicht in die Adresse');
if (($parts['port'] ?? 443) !== 443) fail(400, 'Nur der normale https-Port ist erlaubt');
if (preg_match('/[\x00-\x20\x7f]/', $url)) fail(400, 'Ungültige Adresse');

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
    curl_setopt($curl, CURLOPT_POSTFIELDS, '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getlastmodified/><d:getcontentlength/></d:prop></d:propfind>');
}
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
curl_setopt($curl, CURLOPT_HEADERFUNCTION, function ($curl, string $line) use (&$maintenance): int {
    if (preg_match('/^X-Nextcloud-Maintenance-Mode:\s*1/i', $line)) $maintenance = true;
    return strlen($line);
});

$ok = curl_exec($curl);
$status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
if ($tooLarge) fail(413, 'Datei ist zu groß');
if (!$ok) fail(502, 'Cloud nicht erreichbar');
if ($status === 401 || $status === 403) fail(401, 'Zugang abgelehnt');
if ($status === 404) fail(404, 'Ordner oder Datei nicht gefunden');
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
header('Content-Length: ' . strlen($body));
echo $body;
