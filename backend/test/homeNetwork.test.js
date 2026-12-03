const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {once} = require('node:events');
const {homeNetworkSettings, networkScope} = require('../services/homeNetwork');
const {createApp} = require('../server');

const env = {MARKETPREDICT_LAN_HOST: '192.168.1.20', MARKETPREDICT_LAN_CLIENT: '192.168.1.45'};
test('LAN is opt-in and accepts only distinct private IPv4 addresses', () => {
    assert.equal(homeNetworkSettings({}), null);
    assert.deepEqual(homeNetworkSettings(env), {host: '192.168.1.20', client: '192.168.1.45', portfolio: false});
    assert.equal(homeNetworkSettings({...env, MARKETPREDICT_LAN_PORTFOLIO: '1'}).portfolio, true);
    for (const host of ['', '0.0.0.0', '127.0.0.1', '8.8.8.8', '172.32.0.5', '192.168.1.45']) {
        assert.throws(() => homeNetworkSettings({...env, MARKETPREDICT_LAN_HOST: host}), /soukromé IPv4/);
    }
    assert.throws(() => homeNetworkSettings({...env, MARKETPREDICT_LAN_PORTFOLIO: 'yes'}));
    assert.throws(() => homeNetworkSettings({MARKETPREDICT_LAN_PORTFOLIO: '1'}));
});
test('LAN scope uses actual socket addresses, matching host, and origin for browser writes', () => {
    const lan = homeNetworkSettings(env);
    const make = ({peer = lan.client, server = lan.host, host = lan.host + ':3000', method = 'GET', origin, fetchSite} = {}) => ({
        socket: {remoteAddress: peer, localAddress: server, localPort: 3000}, hostname: host.split(':')[0], method,
        get: key => ({host, origin, 'sec-fetch-site': fetchSite, 'x-forwarded-for': lan.client}[key])
    });
    assert.equal(networkScope(make(), lan), 'lan');
    assert.equal(networkScope(make({peer: '::ffff:192.168.1.45'}), lan), 'lan');
    assert.equal(networkScope(make(), null), null);
    assert.equal(networkScope(make({peer: '192.168.1.99'}), lan), null);
    assert.equal(networkScope(make({host: 'example.invalid:3000'}), lan), null);
    assert.equal(networkScope(make({host: '192.168.1.20:1234'}), lan), null);
    assert.equal(networkScope(make({method: 'POST', origin: 'http://192.168.1.20:3000'}), lan), 'lan');
    assert.equal(networkScope(make({method: 'POST', origin: 'https://example.invalid'}), lan), null);
    assert.equal(networkScope(make({method: 'POST', fetchSite: 'cross-site'}), lan), null);
    assert.equal(networkScope(make({peer: '127.0.0.1', server: '127.0.0.1', host: 'localhost:3000'}), lan), 'local');
});

test('over actual HTTP sockets only the allowed LAN client reaches data; portfolio is separately opt-in', async t => {
    const makeServer = async portfolio => {
        const lan = {host:'127.0.0.2', client:'127.0.0.3', portfolio}; // Exercise distinct connection addresses in the test namespace.
        const fakeStore = {list: async () => ({positions: [], trades: []})};
        const server = createApp({lan, portfolio: fakeStore}).listen(0, lan.host);
        await once(server, 'listening');
        t.after(() => new Promise(resolve => server.close(resolve)));
        return server.address().port;
    };
    const get = (port, path, localAddress) => new Promise((resolve, reject) => {
        const req = http.get({host:'127.0.0.2', port, path, localAddress, agent: false}, res => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
    });
    const port = await makeServer(false);
    assert.equal(await get(port, '/', '127.0.0.3'), 200);
    assert.equal(await get(port, '/api/markets', '127.0.0.3'), 200);
    assert.equal(await get(port, '/api/portfolio', '127.0.0.3'), 403);
    assert.equal(await get(port, '/api/markets', '127.0.0.4'), 403);
    const optIn = await makeServer(true);
    assert.equal(await get(optIn, '/api/portfolio', '127.0.0.3'), 200);
});

test('transaction id fallback on plain HTTP is a cryptographically generated UUID v4', async () => {
    const {tradeId} = await import('../../frontend/js/tradeId.mjs');
    const cryptoLike = {getRandomValues: data => {
        assert.equal(data.length, 16);
        return data.fill(255);
    }};
    assert.equal(tradeId(cryptoLike), 'ffffffff-ffff-4fff-bfff-ffffffffffff');
    assert.equal(tradeId({randomUUID: () => 'native'}), 'native');
});
