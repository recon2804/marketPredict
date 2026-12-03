const {test} = require('node:test');
const assert = require('node:assert/strict');
const {betaForecast, gate} = require('../services/betaForecast');
const {once} = require('node:events');
const {createApp} = require('../server');

function fixture(n, fixed = false) {
    let price = 100;
    const points = Array.from({length: n}, (_, i) => {
        if (i && !fixed) price *= 1 + (Math.floor((i - 1) / 20) % 2 === 0 ? 0.025 : -0.023);
        return {time: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), value: price};
    });
    return {history: {frequency: 'daily', source: 'Test fixture', points}, now: Date.parse(points.at(-1).time)};
}

test('the beta learns patterns in both directions and reports both benchmark metrics', () => {
    const rising = fixture(374), falling = fixture(385);
    const up = betaForecast(rising.history, rising.now), down = betaForecast(falling.history, falling.now);
    assert.deepEqual(up.results.map(r => [r.horizon, r.signal]), [[1, 'buy'], [5, 'buy']]);
    assert.deepEqual(down.results.map(r => r.signal), ['sell', 'sell']);
    for (const r of up.results) {
        assert.ok(r.probabilityUp >= 0.60 && r.probabilityUp < 1);
        assert.ok(r.evaluation.brier < r.evaluation.baselineBrier);
        assert.ok(r.evaluation.accuracy >= r.evaluation.baselineAccuracy);
    }
    const five = up.results[1].evaluation;
    assert.equal(five.samples, 25);
    assert.equal((Date.parse(five.to) - Date.parse(five.from)) / 86_400_000, (five.samples - 1) * 5);
});

test('missing length, flat history, stale feed and wrong frequency never produce a trade signal', () => {
    const short = fixture(100), flat = fixture(200,true);
    const shortResults = betaForecast(short.history, short.now).results;
    assert.equal(shortResults[0].status,'ok');
    assert.equal(shortResults[1].reason,'insufficient-history');
    const longEnough = fixture(190);
    assert.equal(betaForecast(longEnough.history, longEnough.now).results[1].evaluation.samples, 20);
    assert.ok(betaForecast(flat.history,flat.now).results.every(r => r.signal === 'wait' && r.reason === 'benchmark'));
    const res = betaForecast({...short.history, stale: true},short.now);
    assert.ok(res.results.every(r => r.probabilityUp === null && r.signal === 'wait' && r.reason === 'stale'));
    assert.equal(betaForecast(short.history,short.now + 6*86_400_000).results[0].reason,'stale');
    assert.equal(betaForecast({...short.history,frequency:'weekly'},short.now),null);
    assert.equal(betaForecast({...short.history,points:short.history.points.toReversed()},short.now),null);
});

test('strong estimated direction does not bypass historical quality or freshness', () => {
    const r = {status:'ok', balanced:true, probabilityUp:0.87,
        evaluation:{brier:0.30,baselineBrier:0.25,accuracy:0.63,baselineAccuracy:0.62}};
    assert.equal(gate(r,true).reason,'benchmark');
    r.evaluation.brier=0.20;
    assert.equal(gate(r,true).signal,'buy');
    r.probabilityUp=0.13;
    assert.equal(gate(r,true).signal,'sell');
    assert.equal(gate(r,false).signal,'wait');
    r.probabilityUp=0.53;
    assert.equal(gate(r,true).reason,'uncertain');
    r.probabilityUp=0.10;
    r.evaluation.accuracy=0.55;
    assert.equal(gate(r,true).reason,'benchmark');
});

test('the history endpoint exposes beta only for daily data, without touching the portfolio', async t => {
    const f=fixture(200);
    const market={history:async (symbol,frequency)=>({...f.history,symbol,frequency})};
    const server=createApp({market}).listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const root=`http://127.0.0.1:${server.address().port}/api/markets/AAPL/history`;
    const daily=await (await fetch(root)).json();
    assert.equal(daily.beta.mode,'beta');
    assert.deepEqual(daily.beta.results.map(r=>r.horizon),[1,5]);
    assert.equal((await (await fetch(root + '?frequency=weekly')).json()).beta,null);
});
