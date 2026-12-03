const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {mkdtemp, rm, readFile, writeFile} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {once} = require('node:events');
const {MongoClient} = require('mongodb');
const {createMarketService} = require('../services/marketServices');
const {createPortfolioStore, summarize, validateTrade} = require('../services/portfolio');
const {analyze} = require('../services/analytics');
const {createApp} = require('../server');

const day = new Date(Date.UTC(2025, 0, 1));
const points = Array.from({length: 100}, (_, i) => ({
    time: new Date(+day + i * 86400000).toISOString().slice(0, 10), value: 100 + i
}));
const globalQuote = {'Global Quote': {'05. price': '10', '07. latest trading day': '2025-01-03', '10. change percent': '1.23%'}};
const providerDaily = {'Time Series (Daily)': Object.fromEntries([...points].reverse().map(p => [p.time, {'4. close': String(p.value)}]))};
const providerWeekly = {'Weekly Time Series': {'2025-01-03': {'4. close': '8'}, '2025-01-10': {'4. close': '12'}}};
const memoryResponse = body => new Response(JSON.stringify(body));
const tradePayload = overrides => ({id: randomUUID(), date: '2025-01-01', symbol: 'AAPL', side: 'buy', quantity: '2', price: '10', fee: '1', ...overrides});
const trade = overrides => validateTrade(tradePayload(overrides), () => true);

async function fixture(t) {
    const dir = await mkdtemp(join(tmpdir(), 'market-predict-test-'));
    t.after(() => rm(dir, {recursive: true, force: true}));
    return join(dir, 'quota.json');
}

test('quota is shared by history and quote, survives restart, and rolls over at UTC midnight', async t => {
    const quotaPath = await fixture(t);
    let at = Date.UTC(2025, 0, 4);
    const calls = [];
    const config = {apiKey: 'fixture', quotaPath, limit: 3, clock: () => at, request: async url => {
        const name = url.searchParams.get('function');
        calls.push(name);
        return memoryResponse({TIME_SERIES_DAILY: providerDaily, TIME_SERIES_WEEKLY: providerWeekly, GLOBAL_QUOTE: globalQuote}[name]);
    }};
    const one = createMarketService(config);
    const [daily, again, quote, weekly] = await Promise.all([one.history('IBM'), one.history('IBM'), one.quote('IBM'), one.history('IBM', 'weekly')]);
    assert.deepEqual(daily, again);
    assert.deepEqual(daily.points, points);
    assert.equal(quote.changePercent, 1.23);
    assert.deepEqual(weekly.points.map(x => x.value), [8, 12]);
    assert.deepEqual(calls, ['TIME_SERIES_DAILY', 'GLOBAL_QUOTE', 'TIME_SERIES_WEEKLY']);
    assert.equal(JSON.parse(await readFile(quotaPath, 'utf8')).count, 3);
    const two = createMarketService(config);
    await assert.rejects(two.quote('IBM'), {status: 429});
    at += 24 * 60 * 60 * 1000;
    assert.equal((await two.quote('IBM')).price, 10);
    assert.equal(JSON.parse(await readFile(quotaPath, 'utf8')).count, 1);
});

test('missing keys, corrupt quota state, and failed refresh are handled without fabricating prices', async t => {
    const quotaPath = await fixture(t);
    let calls = 0, at = Date.UTC(2025, 0, 4);
    const request = async () => ++calls === 1 ? memoryResponse(globalQuote) : memoryResponse({Information: 'rate limit'});
    const config = {quotaPath, clock: () => at, request};
    await assert.rejects(createMarketService({...config, apiKey: ''}).quote('IBM'), {status: 503});
    const service = createMarketService({...config, apiKey: 'fixture'});
    assert.equal((await service.quote('IBM')).stale, false);
    at += 16 * 60 * 1000;
    assert.equal((await service.quote('IBM')).stale, true);
    await assert.rejects(service.quote('AAPL'), {status: 429});
    assert.equal(calls, 2);
    await writeFile(quotaPath, 'broken state');
    await assert.rejects(createMarketService({...config, apiKey: 'fixture'}).quote('AAPL'), {status: 503});
    assert.equal(calls, 2);
});

test('periods clamp month ends and technical measures use only available closes', async () => {
    const {monthStart} = await import('../../frontend/js/periods.mjs');
    assert.equal(monthStart('2024-03-31', '1M'), '2024-02-29');
    assert.equal(monthStart('2025-03-31', '1M'), '2025-02-28');
    assert.equal(monthStart('2024-02-29', '1Y'), '2023-02-28');
    assert.equal(monthStart('2024-03-31', 'ALL'), null);
    const out = analyze(points);
    assert.equal(out.sma20[0].value, 109.5);
    assert.equal(out.sma50[0].value, 124.5);
    assert.equal(out.rsi[0].value, 100);
    assert.equal(analyze(points.map(x => ({...x, value: 10}))).rsi[0].value, 50);
    assert.equal(out.experiment.observations, 39);
    assert.equal(out.experiment.directionAccuracy, 1);
    assert.equal(out.experiment.baselineAccuracy, 1);
    assert.equal(analyze(points.slice(0, 20)).experiment, null);
});

test('weighted cost, fees, realized P&L, and oversell validation', () => {
    const buy1 = {...trade({quantity: '1', price: '10'}), sequence: 1};
    const buy2 = {...trade({quantity: '1', price: '20', fee: '0'}), sequence: 2};
    const sell = {...trade({side: 'sell', quantity: '0.5', price: '30'}), sequence: 3};
    assert.deepEqual(summarize([sell, buy2, buy1]), {
        quantity: 1.5, openCost: 23.25, realized: 6.25, averageCost: 15.5
    });
    assert.throws(() => summarize([sell]), {status: 409});
    assert.throws(() => summarize([buy1, {...sell, date: '2024-12-01'}]), {status: 409});
    assert.throws(() => trade({date: '2025-02-30'}), {status: 400});
    assert.throws(() => trade({quantity: '0.0000001'}), {status: 400});
    assert.throws(() => trade({side: 'sell', quantity: '1', price: '2', fee: '3'}), {status: 400});
    assert.equal(summarize([
        {...trade({quantity: '0.1'}), sequence: 1},
        {...trade({quantity: '0.2'}), sequence: 2},
        {...trade({quantity: '0.3', side: 'sell'}), sequence: 3}
    ]).quantity, 0);
});

async function serve(t, options) {
    const server = createApp(options).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    return `http://127.0.0.1:${server.address().port}`;
}
const market = {
    history: async (symbol, frequency) => ({points, symbol, frequency}),
    quote: async symbol => ({symbol, price: 10})
};
const post = (base, data, headers = {}) => fetch(base + '/api/portfolio/trades', {
    method: 'POST', headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify(data)
});

test('HTTP entry point serves UI, vendor JS and analytics; invalid requests receive explicit errors', async t => {
    const base = await serve(t, {market, portfolio: {list: async () => {throw new Error('test unreachable');}}});
    const home = await fetch(base);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /MarketPredict/);
    const vendor = await fetch(base + '/vendor/chart.js');
    assert.equal(vendor.status, 200);
    assert.match(await vendor.text(), /TradingView/);
    assert.match((await fetch(base + '/js/periods.mjs')).headers.get('content-type'), /javascript/);
    assert.equal((await (await fetch(base + '/api/markets/IBM/history')).json()).analytics.sma50.length, 51);
    assert.equal((await (await fetch(base + '/api/markets/IBM/history?frequency=weekly')).json()).analytics, null);
    assert.equal((await fetch(base + '/api/markets/IBM/history?frequency=invalid')).status, 400);
    assert.equal((await fetch(base + '/api/markets/UNKNOWN/quote')).status, 404);
    assert.equal((await fetch(base + '/api/portfolio')).status, 503);
    assert.equal((await post(base, tradePayload(), {Origin: 'https://other.invalid'})).status, 403);
    assert.equal((await post(base, tradePayload({symbol: 'UNKNOWN'}))).status, 400);
});

test('MongoDB integration: persistence, concurrent oversell rejection, safe retry', {
    skip: !process.env.TEST_MONGODB_URI
}, async t => {
    const client = new MongoClient(process.env.TEST_MONGODB_URI, {serverSelectionTimeoutMS: 2000});
    const db = client.db('marketpredict_test_' + randomUUID().replaceAll('-', ''));
    t.after(async () => { try { await db.dropDatabase(); } finally { await client.close(); } });
    const collection = db.collection('positions_v1');
    const base = await serve(t, {market, portfolio: createPortfolioStore(collection)});
    const buy = tradePayload({quantity: '2', price: '10'});
    assert.equal((await post(base, buy)).status, 201);
    assert.equal((await post(base, buy)).status, 200);
    const results = await Promise.all([1, 2].map(() => post(base, tradePayload({quantity: '1.5', price: '20', side: 'sell'}))));
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    const freshClient = new MongoClient(process.env.TEST_MONGODB_URI, {serverSelectionTimeoutMS: 2000});
    try {
        const result = await createPortfolioStore(freshClient.db(db.databaseName).collection('positions_v1')).list();
        assert.equal(result.positions[0].quantity, 0.5);
        assert.equal(result.positions[0].realized, 13.25);
        assert.equal(result.trades.length, 2);
    } finally { await freshClient.close(); }
});
