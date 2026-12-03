const {isIPv4} = require('node:net');
const LOOPBACK = '127.0.0.1';
const localHostnames = new Set(['localhost', LOOPBACK, '[::1]']);

function privateIp(ip) {
    if (!isIPv4(ip)) return false;
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168;
}
function homeNetworkSettings(env = process.env) {
    const host = env.MARKETPREDICT_LAN_HOST?.trim() || '';
    const client = env.MARKETPREDICT_LAN_CLIENT?.trim() || '';
    const access = env.MARKETPREDICT_LAN_PORTFOLIO?.trim() || '0';
    if (!['0', '1'].includes(access)) throw new Error('MARKETPREDICT_LAN_PORTFOLIO musí být 0 nebo 1.');
    if (!host && !client && access === '0') return null;
    if (!privateIp(host) || !privateIp(client) || host === client) {
        throw new Error('Domácí Wi-Fi vyžaduje dvě různé soukromé IPv4 adresy: počítače a iPhonu.');
    }
    return {host, client, portfolio: access === '1'};
}

function networkScope(req, lan) {
    const normalize = ip => ip?.replace(/^::ffff:/i, '');
    const {socket} = req;
    const peer = normalize(socket.remoteAddress), server = normalize(socket.localAddress);
    const authority = req.get('host')?.toLowerCase();
    if (!authority) return null;
    let zone = null;
    if ([LOOPBACK, '::1'].includes(server) && [LOOPBACK, '::1'].includes(peer) && localHostnames.has(req.hostname)) {
        zone = 'local';
    } else if (lan && server === lan.host && peer === lan.client &&
        (authority === `${lan.host}:${socket.localPort}` || (socket.localPort === 80 && authority === lan.host))) {
        zone = 'lan';
    }
    if (!zone) return null;
    if (!['GET', 'HEAD'].includes(req.method)) {
        const origin = req.get('origin');
        if ((origin && origin !== `http://${authority}`) || req.get('sec-fetch-site') === 'cross-site') return null;
    }
    return zone;
}
module.exports = {homeNetworkSettings, networkScope, LOOPBACK};
