<?php
/**
 * Vermittelt Nachrichten für die gemeinsame Probe über das Internet.
 *
 * Der Server kennt nur Räume und Nachrichten, die Logik steckt in js/jam/room.js. Dazu gehört die
 * Serverzeit, an der sich alle Geräte ausrichten. Nachrichten (auch Noten) werden nach
 * MESSAGE_SECONDS gelöscht, Räume nach ROOM_SECONDS ohne Aktivität.
 *
 * POST mit JSON: {action: create|join|poll|send|leave, …}
 */
declare(strict_types=1);

const MESSAGE_SECONDS = 120;
const ROOM_SECONDS = 3 * 3600;
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
const MAX_ROOM_BYTES = 60 * 1024 * 1024;
const MAX_ROOMS = 300;
const MAX_MEMBERS = 80;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

header('Cache-Control: no-store');
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');

function fail(int $status, string $message): never {
    http_response_code($status);
    echo json_encode(['error' => $message], JSON_UNESCAPED_UNICODE);
    exit;
}

function answer(array $data): never {
    echo json_encode($data + ['now' => microtime(true) * 1000], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail(405, 'Nur POST erlaubt');
if (!str_starts_with($_SERVER['CONTENT_TYPE'] ?? '', 'application/json')) fail(415, 'JSON erwartet');
if (($_SERVER['HTTP_SEC_FETCH_SITE'] ?? 'same-origin') !== 'same-origin') fail(403, 'Fremde Seite');
$raw = file_get_contents('php://input', false, null, 0, MAX_MESSAGE_BYTES + 1);
if (strlen($raw) > MAX_MESSAGE_BYTES) fail(413, 'Nachricht ist zu groß');
$input = json_decode($raw, true);
if (!is_array($input)) fail(400, 'Ungültige Anfrage');

$root = sys_get_temp_dir() . '/musictrack-jam';
if (!is_dir($root) && !@mkdir($root, 0700, true) && !is_dir($root)) fail(500, 'Kein Speicherplatz für Räume');

function removeRoom(string $dir): void {
    foreach (glob("$dir/*") ?: [] as $file) @unlink($file);
    @rmdir($dir);
}

/** Öffnet den Raum mit Sperre, ändert ihn und speichert ihn wieder */
function withRoom(string $dir, callable $change): mixed {
    $file = @fopen("$dir/room", 'r+');
    if (!$file) fail(404, 'Diese Probe gibt es nicht (mehr)');
    flock($file, LOCK_EX);
    $room = json_decode(stream_get_contents($file), true);
    if (!is_array($room)) fail(404, 'Diese Probe gibt es nicht (mehr)');
    $result = $change($room);
    ftruncate($file, 0);
    rewind($file);
    fwrite($file, json_encode($room));
    fflush($file);
    flock($file, LOCK_UN);
    fclose($file);
    return $result;
}

function addMember(array &$room): array {
    if (count($room['members']) >= MAX_MEMBERS) fail(409, 'Die Probe ist voll');
    $id = bin2hex(random_bytes(6));
    $token = bin2hex(random_bytes(16));
    $room['members'][$id] = hash('sha256', $token);
    return ['id' => $id, 'token' => $token];
}

$action = $input['action'] ?? '';

if ($action === 'create') {
    $rooms = glob("$root/*", GLOB_ONLYDIR) ?: [];
    foreach ($rooms as $dir) {
        if (@filemtime("$dir/room") < time() - ROOM_SECONDS) removeRoom($dir);
    }
    if (count($rooms) >= MAX_ROOMS && count(glob("$root/*", GLOB_ONLYDIR) ?: []) >= MAX_ROOMS) fail(503, 'Gerade sind zu viele Proben offen');
    do {
        $code = '';
        for ($i = 0; $i < 6; $i++) $code .= CODE_CHARS[random_int(0, strlen(CODE_CHARS) - 1)];
        $dir = "$root/$code";
    } while (!@mkdir($dir, 0700));
    $room = ['members' => [], 'seq' => 0];
    $member = addMember($room);
    $room['host'] = $member['id'];
    file_put_contents("$dir/room", json_encode($room));
    answer(['code' => $code, 'host' => $member['id'], 'since' => 0] + $member);
}

$code = $input['code'] ?? '';
if (!is_string($code) || !preg_match('/^[A-Z2-9]{6}$/', $code)) fail(400, 'Ungültiger Code');
$dir = "$root/$code";

if ($action === 'join') {
    usleep(150000); // Durchprobieren von Codes ausbremsen
    answer(withRoom($dir, function (array &$room) use ($code) {
        return ['code' => $code, 'host' => $room['host'], 'since' => $room['seq']] + addMember($room);
    }));
}

$id = (string) ($input['id'] ?? '');
$token = (string) ($input['token'] ?? '');
$check = function (array $room) use ($id, $token): void {
    if (!isset($room['members'][$id]) || !hash_equals($room['members'][$id], hash('sha256', $token))) fail(403, 'Nicht in dieser Probe');
};

if ($action === 'send') {
    if (!isset($input['message']) || !is_array($input['message'])) fail(400, 'Nachricht fehlt');
    $only = isset($input['only']) && is_array($input['only']) ? array_values(array_filter($input['only'], 'is_string')) : null;
    withRoom($dir, function (array &$room) use ($check, $dir, $id, $input, $only) {
        $check($room);
        $size = 0;
        foreach (glob("$dir/m*") ?: [] as $file) {
            if (@filemtime($file) < time() - MESSAGE_SECONDS) @unlink($file);
            else $size += (int) @filesize($file);
        }
        if ($size > MAX_ROOM_BYTES) fail(507, 'Zu viele Daten auf einmal');
        $seq = ++$room['seq'];
        file_put_contents(sprintf('%s/m%010d', $dir, $seq), json_encode(['seq' => $seq, 'from' => $id, 'only' => $only, 'message' => $input['message']], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    });
    answer(['ok' => true]);
}

if ($action === 'poll') {
    $since = (int) ($input['since'] ?? 0);
    $seq = withRoom($dir, function (array &$room) use ($check) {
        $check($room);
        return $room['seq'];
    });
    $messages = [];
    if ($seq > $since) {
        foreach (glob("$dir/m*") ?: [] as $file) {
            $number = (int) substr(basename($file), 1);
            if ($number <= $since || $number > $seq) continue;
            $entry = json_decode((string) @file_get_contents($file), true);
            if (!is_array($entry) || $entry['from'] === $id) continue;
            if ($entry['only'] !== null && !in_array($id, $entry['only'], true)) continue;
            $messages[] = ['from' => $entry['from'], 'message' => $entry['message']];
        }
    }
    answer(['since' => $seq, 'messages' => $messages]);
}

if ($action === 'leave') {
    $isHost = withRoom($dir, function (array &$room) use ($check, $id) {
        $check($room);
        unset($room['members'][$id]);
        return $room['host'] === $id;
    });
    if ($isHost) removeRoom($dir);
    answer(['ok' => true]);
}

fail(400, 'Unbekannte Aktion');
