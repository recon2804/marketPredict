export function tradeId(cryptoApi = globalThis.crypto) {
    if (typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
    // randomUUID is not exposed on plain HTTP LAN pages; getRandomValues is.
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
