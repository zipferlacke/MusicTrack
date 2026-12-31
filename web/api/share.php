<?php
/**
 * Liest öffentliche Freigabe-Links von Google Drive, HiDrive (Strato und IONOS) und OneDrive. Nur lesend und ohne Konto.
 * Freigaben von Nextcloud gehen über api/webdav.php.
 *
 * Browser dürfen diese Dienste nicht direkt ansprechen (CORS). Diese Datei speichert nichts und protokolliert keine Passwörter.
 * Angesprochen werden nur die fest eingetragenen Server.
 *
 * POST mit JSON
 *   provider: google | hidrive | onedrive
 *   share:    google Ordner-Id, hidrive Id der Freigabe, onedrive ganzer Link
 *   key:      nur google, resourcekey aus dem Link (optional)
 *   password: nur hidrive (optional)
 *   action:   list | file
 *   id:       Ordner oder Datei aus einer früheren Liste, leer = der freigegebene Ordner
 *   token:    aus einer früheren Antwort (optional), spart die erneute Anmeldung
 * list antwortet mit {entries:[{id, name, isFolder, size, modified, etag}], token}, file mit dem Inhalt.
 */
declare(strict_types=1);

const MAX_BYTES = 30 * 1024 * 1024;
const TIMEOUT_SECONDS = 40;
const MAX_PAGES = 20;
const HIDRIVE = 'https://api.hidrive.strato.com/2.1';
const ONEDRIVE = 'https://api.onedrive.com/v1.0';
/** So melden sich Browser ohne Konto bei OneDrive an */
const ONEDRIVE_APP = '5cbed6ac-a083-4e14-b191-b4ba07653de2';
/** Nur diese Server und was darunter liegt */
const SERVERS = [
    'google' => ['drive.google.com', 'drive.usercontent.google.com', 'docs.google.com', 'googleusercontent.com'],
    'hidrive' => ['hidrive.strato.com'],
    'onedrive' => ['api.onedrive.com', 'api-badgerp.svc.ms', 'microsoftpersonalcontent.com', '1drv.com', 'livefilestore.com'],
];

header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function fail(int $status, string $message): never {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => $message], JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail(405, 'Nur POST erlaubt');
if (!in_array($_SERVER['HTTP_SEC_FETCH_SITE'] ?? 'same-origin', ['same-origin'], true)) fail(403, 'Fremde Seite');
// Diesen Typ kann eine fremde Seite ohne CORS-Freigabe nicht schicken
if (!str_starts_with($_SERVER['CONTENT_TYPE'] ?? '', 'application/json')) fail(400, 'Nicht erlaubt');

$input = json_decode(file_get_contents('php://input', false, null, 0, 20000) ?: '', true);
if (!is_array($input)) fail(400, 'Nicht erlaubt');
$text = fn(string $name): string => is_string($input[$name] ?? null) ? $input[$name] : '';
$provider = $text('provider');
$share = $text('share');
$id = $text('id');
$token = $text('token');
$isFile = $text('action') === 'file';
if (!isset(SERVERS[$provider]) || preg_match('/[\x00-\x1f\x7f]/', $token)) fail(400, 'Nicht erlaubt');

function isAllowed(string $url, string $provider): bool {
    $parts = parse_url($url);
    if (($parts['scheme'] ?? '') !== 'https' || ($parts['port'] ?? 443) !== 443 || isset($parts['user'])) return false;
    $host = strtolower($parts['host'] ?? '');
    foreach (SERVERS[$provider] as $server) if ($host === $server || str_ends_with($host, ".$server")) return true;
    return false;
}

/**
 * Folgt Weiterleitungen nur innerhalb der erlaubten Server. Die Anmeldung geht nur an den ersten.
 * @return array{status:int, type:string, body:string, blocked:bool} blocked = es ging woandershin weiter, meist zur Anmeldung
 */
function fetchUrl(string $provider, string $url, array $headers = [], ?string $post = null): array {
    $firstHost = parse_url($url, PHP_URL_HOST);
    for ($step = 0; $step < 6; $step++) {
        if (!isAllowed($url, $provider)) return ['status' => 0, 'type' => '', 'body' => '', 'blocked' => true];
        $body = '';
        $tooLarge = false;
        $isFirst = parse_url($url, PHP_URL_HOST) === $firstHost;
        $curl = curl_init($url);
        curl_setopt_array($curl, [
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => TIMEOUT_SECONDS,
            CURLOPT_PROXY => '',
            CURLOPT_ENCODING => '',
            // Ohne Browser-Kennung schickt OneDrive manche Dateien nicht
            CURLOPT_USERAGENT => 'Mozilla/5.0 (compatible; MusicTrack)',
            CURLOPT_HTTPHEADER => $isFirst ? $headers : [],
            CURLOPT_WRITEFUNCTION => function ($curl, string $chunk) use (&$body, &$tooLarge): int {
                if (strlen($body) + strlen($chunk) > MAX_BYTES) {
                    $tooLarge = true;
                    return 0;
                }
                $body .= $chunk;
                return strlen($chunk);
            },
        ]);
        if ($post !== null) curl_setopt_array($curl, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => $post]);
        $ok = curl_exec($curl);
        if ($tooLarge) fail(413, 'Datei ist zu groß');
        if (!$ok) fail(502, 'Cloud nicht erreichbar');
        $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        $next = (string) curl_getinfo($curl, CURLINFO_REDIRECT_URL);
        if ($status < 300 || $status >= 400 || $next === '') {
            return ['status' => $status, 'type' => (string) curl_getinfo($curl, CURLINFO_CONTENT_TYPE), 'body' => $body, 'blocked' => false];
        }
        $url = $next;
        $post = null;
    }
    fail(502, 'Cloud nicht erreichbar');
}

/** Bricht mit einer Meldung ab, wenn die Antwort nicht gut ist */
function check(array $answer): array {
    ['status' => $status] = $answer;
    if ($answer['blocked'] || $status === 401 || $status === 403) fail(401, 'Zugang abgelehnt');
    if ($status === 404 || $status === 410) fail(404, 'Ordner oder Datei nicht gefunden');
    if ($status < 200 || $status >= 300) fail(502, "Die Cloud antwortet mit Status $status");
    return $answer;
}

function json(array $answer): array {
    $data = json_decode(check($answer)['body'], true);
    if (!is_array($data)) fail(502, 'Unerwartete Antwort der Cloud');
    return $data;
}

/* ===== Google Drive: die Ansicht zum Einbetten braucht weder Konto noch Schlüssel ===== */

function googleKey(string $key): string {
    if ($key !== '' && !preg_match('/^[\w-]{1,100}$/', $key)) fail(400, 'Ungültige Adresse');
    return $key === '' ? '' : '&resourcekey=' . $key;
}

function googleList(string $folder, string $key): array {
    // Der Schlüssel gehört zum freigegebenen Ordner, an anderen stört er nicht
    $html = check(fetchUrl('google', "https://drive.google.com/embeddedfolderview?id=$folder&hl=en" . googleKey($key)))['body'];
    $document = new DOMDocument();
    @$document->loadHTML('<?xml encoding="utf-8"?>' . $html);
    if ($document->getElementsByTagName('title')->length === 0) fail(502, 'Unerwartete Antwort der Cloud');
    $xpath = new DOMXPath($document);
    $entries = [];
    foreach ($xpath->query('//a[@href]') as $link) {
        $isFolder = (bool) preg_match('~^https://drive\.google\.com/drive/(?:u/\d+/)?folders/([\w-]{10,})~', $link->getAttribute('href'), $match);
        // Google-Dokumente (docs.google.com) sind keine Noten
        if (!$isFolder && !preg_match('~^https://drive\.google\.com/file/d/([\w-]{10,})~', $link->getAttribute('href'), $match)) continue;
        $title = $xpath->query('.//*[contains(concat(" ", @class, " "), " flip-entry-title ")]', $link)->item(0) ?? $link;
        $name = trim($title->textContent);
        // Die Größe steht dort nicht, nur ein ungefähres Datum (heute die Uhrzeit). Ändert es sich, vergleicht die App den Inhalt
        $box = $xpath->query('ancestor::*[contains(concat(" ", @class, " "), " flip-entry ")][1]', $link)->item(0) ?? $link;
        $date = trim(str_replace($title->textContent, '', $box->textContent));
        if ($name !== '') $entries[$match[1]] = ['id' => $match[1], 'name' => $name, 'isFolder' => $isFolder, 'size' => 0, 'modified' => 0, 'etag' => $match[1] . ' ' . mb_substr(preg_replace('/\s+/u', ' ', $date), 0, 40)];
    }
    return array_values($entries);
}

function googleFile(string $file): string {
    $answer = check(fetchUrl('google', "https://drive.usercontent.google.com/download?id=$file&export=download&confirm=t"));
    // Statt der Datei kommt eine Seite, wenn sie gesperrt ist oder heute zu oft geladen wurde
    if (str_starts_with($answer['type'], 'text/html')) fail(401, 'Zugang abgelehnt');
    return $answer['body'];
}

/* ===== HiDrive: Strato und IONOS haben dieselbe Schnittstelle ===== */

function hidriveToken(string $share, string $password): string {
    $query = ['id' => $share] + ($password === '' ? [] : ['password' => $password]);
    $data = json(fetchUrl('hidrive', HIDRIVE . '/share/token', ['Content-Type: application/x-www-form-urlencoded'], http_build_query($query)));
    return is_string($data['access_token'] ?? null) ? $data['access_token'] : fail(502, 'Unerwartete Antwort der Cloud');
}

function hidrive(string $path, array $query, string $share, string $password, string &$token): array {
    $url = HIDRIVE . $path . '?' . http_build_query($query, '', '&', PHP_QUERY_RFC3986);
    $isFresh = $token === '';
    if ($isFresh) $token = hidriveToken($share, $password);
    $answer = fetchUrl('hidrive', $url, ["Authorization: Bearer $token"]);
    // Nach vier Stunden gilt die Anmeldung nicht mehr
    if ($answer['status'] === 401 && !$isFresh) {
        $token = hidriveToken($share, $password);
        $answer = fetchUrl('hidrive', $url, ["Authorization: Bearer $token"]);
    }
    return check($answer);
}

function hidriveList(string $folder, string $share, string $password, string &$token): array {
    // Ohne Pfad und ohne Id antwortet HiDrive mit 400. „/“ ist der freigegebene Ordner selbst
    $data = json(hidrive('/dir', ($folder === '' ? ['path' => '/'] : ['pid' => $folder]) + ['members' => 'all', 'limit' => '5000', 'fields' => 'members.id,members.name,members.type,members.size,members.mtime'], $share, $password, $token));
    $entries = [];
    foreach ($data['members'] ?? [] as $member) {
        if (!in_array($member['type'] ?? '', ['dir', 'file'], true)) continue;
        $modified = (int) ($member['mtime'] ?? 0);
        $size = (int) ($member['size'] ?? 0);
        $isFolder = $member['type'] === 'dir';
        $entries[] = ['id' => (string) $member['id'], 'name' => rawurldecode((string) $member['name']), 'isFolder' => $isFolder, 'size' => $isFolder ? 0 : $size, 'modified' => $modified * 1000, 'etag' => "$modified-$size"];
    }
    return $entries;
}

/* ===== OneDrive (privat): derselbe Weg, den die Webseite ohne Konto nimmt. Microsoft beschreibt ihn nirgends ===== */

function onedriveToken(): string {
    $data = json(fetchUrl('onedrive', 'https://api-badgerp.svc.ms/v1.0/token', ['Content-Type: application/json'], json_encode(['appId' => ONEDRIVE_APP])));
    return is_string($data['token'] ?? null) ? $data['token'] : fail(502, 'Unerwartete Antwort der Cloud');
}

function onedrive(string $url, string &$token): array {
    $isFresh = $token === '';
    if ($isFresh) $token = onedriveToken();
    $headers = fn() => ["Authorization: Badger $token", 'Prefer: autoredeem'];
    $answer = fetchUrl('onedrive', $url, $headers());
    if ($answer['status'] === 401 && !$isFresh) {
        $token = onedriveToken();
        $answer = fetchUrl('onedrive', $url, $headers());
    }
    return json($answer);
}

function onedriveList(string $folder, string $share, string &$token): array {
    [$drive, $item] = explode('/', "$folder/");
    $url = $folder === ''
        ? ONEDRIVE . '/shares/u!' . rtrim(strtr(base64_encode($share), '+/', '-_'), '=') . '/driveItem/children'
        : ONEDRIVE . '/drives/' . rawurlencode($drive) . '/items/' . rawurlencode($item) . '/children';
    $entries = [];
    for ($page = 0; $url !== '' && $page < MAX_PAGES; $page++) {
        $data = onedrive($url, $token);
        foreach ($data['value'] ?? [] as $entry) {
            $parent = $entry['parentReference']['driveId'] ?? $drive;
            $entries[] = [
                'id' => "$parent/{$entry['id']}", 'name' => (string) $entry['name'], 'isFolder' => isset($entry['folder']), 'size' => isset($entry['folder']) ? 0 : (int) ($entry['size'] ?? 0),
                'modified' => (int) strtotime($entry['lastModifiedDateTime'] ?? '') * 1000, 'etag' => trim((string) ($entry['cTag'] ?? $entry['eTag'] ?? $entry['lastModifiedDateTime'] ?? ''), '"')
            ];
        }
        $url = (string) ($data['@odata.nextLink'] ?? '');
    }
    return $entries;
}

function onedriveFile(string $file, string &$token): string {
    [$drive, $item] = explode('/', "$file/");
    $data = onedrive(ONEDRIVE . '/drives/' . rawurlencode($drive) . '/items/' . rawurlencode($item), $token);
    $url = $data['@content.downloadUrl'] ?? $data['@microsoft.graph.downloadUrl'] ?? '';
    if ($url === '') fail(404, 'Ordner oder Datei nicht gefunden');
    return check(fetchUrl('onedrive', $url))['body'];
}

/* ===== Anfrage beantworten ===== */

$valid = match ($provider) {
    'google' => preg_match('/^[\w-]{10,100}$/', $share) && preg_match('/^[\w-]{0,100}$/', $id),
    'hidrive' => preg_match('/^[\w.-]{3,100}$/', $share) && preg_match('/^[\w.-]{0,100}$/', $id),
    'onedrive' => preg_match('~^https://1drv\.ms/[\w!./-]{5,300}$~', $share) && preg_match('~^(?:[\w!.-]{1,150}/[\w!.-]{1,150})?$~', $id),
};
if (!$valid || ($isFile && $id === '')) fail(400, 'Ungültige Adresse');

if ($isFile) {
    $body = match ($provider) {
        'google' => googleFile($id),
        'hidrive' => hidrive('/file', ['pid' => $id], $share, $text('password'), $token)['body'],
        'onedrive' => onedriveFile($id, $token),
    };
    // Nie als Webseite ausliefern
    header('Content-Type: application/octet-stream');
    header('Content-Disposition: attachment');
    header('Content-Length: ' . strlen($body));
    echo $body;
    exit;
}
$entries = match ($provider) {
    'google' => googleList($id === '' ? $share : $id, $text('key')),
    'hidrive' => hidriveList($id, $share, $text('password'), $token),
    'onedrive' => onedriveList($id, $share, $token),
};
header('Content-Type: application/json; charset=utf-8');
echo json_encode(['entries' => $entries, 'token' => $token], JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
