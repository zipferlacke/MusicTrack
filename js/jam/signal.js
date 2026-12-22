/**
 * Verbindungsdaten für WebRTC so kurz, dass sie gut in einen QR-Code passen.
 * Aufbau: Art_Id_ufrag_pwd_Fingerabdruck_Adresse,Port_Adresse,Port …
 */
const MAX_ADDRESSES = 6;
const PATTERN = {
    kind:/^[oa]$/,
    id:/^[0-9a-f]{12}$/,
    ufrag:/^[A-Za-z0-9+/]{4,256}$/,
    pwd:/^[A-Za-z0-9+/]{22,256}$/,
    fingerprint:/^[A-Za-z0-9+/]{43}$/,
    address:/^(?:[0-9.]{7,15}|[0-9a-fA-F:]{2,39}|[0-9a-fA-F-]{36}\.local)$/,
};

/**
 * @param {RTCSessionDescription} description
 * @param {string} id Eigene Kennung im Raum
 * @returns {string}
 */
export function encodeSignal({type, sdp}, id){
    const value = (name) => sdp.match(new RegExp(`^a=${name}:(\\S+)`, "m"))[1];
    const hex = sdp.match(/^a=fingerprint:sha-256 (\S+)/mi)[1].split(":");
    const fingerprint = btoa(String.fromCharCode(...hex.map(byte => parseInt(byte, 16)))).replace(/=+$/, "");
    const addresses = [...sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gmi)].map(([, address, port]) => `${address},${port}`);
    // IPv4 zuerst, das klappt in Hotspots am ehesten
    const sorted = [...new Set(addresses)].sort((a, b) => a.includes(":") - b.includes(":")).slice(0, MAX_ADDRESSES);
    if(sorted.length == 0) throw new Error("Kein Netzwerk gefunden. Das Gerät muss mit einem WLAN oder Hotspot verbunden sein.");
    return [type == "offer" ? "o" : "a", id, value("ice-ufrag"), value("ice-pwd"), fingerprint, ...sorted].join("_");
}

/**
 * Prüft die Daten streng, denn sie kommen von außen und landen in der Verbindungsbeschreibung
 * @param {string} text
 * @returns {{id:string, description:RTCSessionDescriptionInit}|null} null = keine gültigen Daten
 */
export function decodeSignal(text){
    const [kind, id, ufrag, pwd, fingerprint, ...addresses] = String(text).split("_");
    const values = {kind, id, ufrag, pwd, fingerprint};
    if(!Object.entries(values).every(([name, value]) => PATTERN[name].test(value ?? ""))) return null;
    const candidates = addresses.slice(0, MAX_ADDRESSES).map(entry => {
        const [address, port] = entry.split(",");
        return {address, port:Number(port)};
    });
    if(candidates.length == 0 || !candidates.every(({address, port}) => PATTERN.address.test(address) && Number.isInteger(port) && port > 0 && port < 65536)) return null;

    const hex = [...atob(fingerprint)].map(char => char.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase()).join(":");
    const isOffer = kind == "o";
    return {id, description:{type:isOffer ? "offer" : "answer", sdp:[
        "v=0",
        "o=- 1 1 IN IP4 127.0.0.1",
        "s=-",
        "t=0 0",
        "a=group:BUNDLE 0",
        "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
        "c=IN IP4 0.0.0.0",
        `a=ice-ufrag:${ufrag}`,
        `a=ice-pwd:${pwd}`,
        `a=fingerprint:sha-256 ${hex}`,
        `a=setup:${isOffer ? "actpass" : "active"}`,
        "a=mid:0",
        "a=sctp-port:5000",
        "a=max-message-size:262144",
        ...candidates.map(({address, port}, index) => `a=candidate:${index+1} 1 udp ${2113937151 - index} ${address} ${port} typ host`),
        ""
    ].join("\r\n")}};
}
