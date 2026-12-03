const {test} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const {dailyPrices, longPrices, goldPrices, createSpecialMarkets, GOLD_URL, VWCE_HISTORY_URL} = require('../services/specialMarkets');
const {createApp} = require('../server');

const at = Date.parse('2026-03-12T12:00:00Z');
const html = `<title>Vanguard ETF (VWCE.DE) Stock Historical Prices &amp; Data - Yahoo Finance</title>
<span>XETRA - Delayed Quote</span><span>Currency in EUR</span>
<table><thead><tr><th>Date</th><th>Open</th><th>High</th><th>Low</th><th>Close <span>tooltip</span></th><th>Adj Close</th></tr></thead>
<tbody><tr><td>Mar 12, 2026</td><td>111.00</td><td>111.00</td><td>111.00</td><td>111.00</td><td>112.00</td></tr>
<tr><td>Mar 11, 2026</td><td>103.00</td><td>103.00</td><td>103.00</td><td>104.00</td><td>105.00</td></tr>
<tr><td>Mar 10, 2026</td><td>99.00</td><td>99.00</td><td>99.00</td><td>100.00</td><td>101.00</td></tr></tbody></table>`;
const priceTable = overrides => ({
    GoodsForm: 3, GoodsMotif: 1, NameTable: 'Investiční zlaté slitky Lady Fortuna', Currency: 'CZK',
    items: [{Weight: '10.00', PriceMetal: 22220, PremiumIbis: 2202, PremiumIplan: 1234, PriceTotal: 25656, ...overrides}]
});
const dealer = (table = priceTable(), currency = 'CZK') =>
    '<script type="application/json" id="__NEXT_DATA__">' + JSON.stringify({
        props: {pageProps: {selectedCurrency: currency, repurchasePrices: {
            DateUpdate: '2026-03-11T18:00:10.000',
            tables: [{...priceTable(), GoodsMotif: 11}, table]
        }}}
    }) + '</script>';

test('VWCE validates EUR and Xetra, excludes an unfinished session and uses Close rather than Adj Close', () => {
    assert.deepEqual(dailyPrices(html, at), [{time: '2026-03-10', value: 100}, {time: '2026-03-11', value: 104}]);
    assert.equal(dailyPrices(html, at + 6 * 3600000).at(-1).time, '2026-03-12');
    assert.throws(() => dailyPrices(html.replace('Currency in EUR', 'Currency in USD'), at));
    assert.throws(() => dailyPrices(html.replace('XETRA', 'Frankfurt'), at));
});
test('long VWCE history keeps weekly granularity, omits the latest incomplete week and rejects other tickers', () => {
    const quote = {close: [98, 99, 101]};
    const meta = {symbol: 'VWCE.DE', currency: 'EUR', fullExchangeName: 'XETRA', dataGranularity: '1wk'};
    const timestamp = ['2026-02-23','2026-03-02','2026-03-09'].map(t => Date.parse(t) / 1000);
    const input = {chart: {result: [{meta, timestamp, indicators: {quote:[quote]}}]}};
    const out = longPrices(input, '2026-03-11');
    assert.equal(out.frequency, 'weekly');
    assert.equal(out.points.length, 2);
    meta.symbol = 'VWCE.MI';
    assert.throws(() => longPrices(input, '2026-03-11'));
});
test('exact CZK 10g dealer price and separate premiums, never pricing another bar', () => {
    const gold = goldPrices(dealer());
    assert.equal(gold.weightGrams, 10);
    assert.deepEqual(gold.metal, {bar: 22220, gram: 2222});
    assert.deepEqual(gold.total, {bar: 25656, gram: 2565.6});
    assert.throws(() => goldPrices(dealer(priceTable({Weight: '1.00'}))));
    assert.throws(() => goldPrices(dealer(priceTable(), 'EUR')));
    assert.throws(() => goldPrices(dealer(priceTable({PriceTotal: 1}))));
    assert.throws(() => goldPrices('<html>Unavailable</html>'));
});
test('legitimate market API calls are cached and a provider failure does not display invented values', async () => {
    let calls = 0, clock = at, failed = false;
    const service = createSpecialMarkets({now: () => clock, request: async url => {
        calls++;
        if (failed) return new Response('unavailable', {status: 429});
        return new Response(url === GOLD_URL ? dealer() : url === VWCE_HISTORY_URL ? html : '');
    }});
    const [q, h, g] = await Promise.all([service.quote(), service.history('daily'), service.gold()]);
    assert.equal(calls, 2);
    assert.equal(q.currency, 'EUR');
    assert.equal(q.price, h.points.at(-1).value);
    assert.equal(g.stale, false);
    clock += 16 * 60_000;
    failed = true;
    const [q2, g2] = await Promise.all([service.quote(), service.gold()]);
    assert.equal(q2.stale && g2.stale, true);
    assert.equal(q2.price, q.price);
    await service.quote();
    assert.equal(calls, 4);
});
test('HTTP API keeps VWCE separate from the USD portfolio and exposes gold independently', async t => {
    const special = createSpecialMarkets({now: () => at, request: async url => new Response(url === GOLD_URL ? dealer() : html)});
    const market = {quote: async () => { throw new Error('must not route VWCE to Alpha Vantage'); }};
    const server = createApp({special, market}).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const root = `http://127.0.0.1:${server.address().port}/api/`;
    const request = async path => {
        const r = await fetch(root + path);
        assert.equal(r.status, 200);
        return r.json();
    };
    assert.equal((await request('markets/VWCE')).portfolioEligible, false);
    assert.equal((await request('markets/VWCE/quote')).currency, 'EUR');
    assert.equal((await request('markets/VWCE/history')).points.length, 2);
    assert.equal((await request('gold/lady-fortuna-10g')).weightGrams, 10);
    const trade = await fetch(root + 'portfolio/trades', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({
            symbol:'VWCE', side:'buy', date:'2026-01-01', quantity:'1', price:'100', id:randomUUID()
        })
    });
    assert.equal(trade.status, 400);
});
