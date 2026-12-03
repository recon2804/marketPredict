const {MarketError, isDate} = require('./marketServices');
const VWCE_HISTORY_URL = 'https://finance.yahoo.com/quote/VWCE.DE/history/';
const VWCE_LONG_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/VWCE.DE?range=max&interval=1d';
const GOLD_URL = 'https://ibisingold.com/informace/vykup?currency=CZK&weight=10';
const VWCE_SOURCE = 'Yahoo Finance · Xetra';
const MINUTE = 60_000;
const berlin = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short'});
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const integerMoney = n => typeof n === 'number' && Number.isSafeInteger(Math.round(n * 100)) && n >= 0;

function berlinDay(timestamp) { return berlin.format(timestamp).slice(0, 10); }
function dailyPrices(html, now = Date.now()) {
    if (!/<title[^>]*>[^<]*\(VWCE\.DE\)[^<]*Yahoo Finance<\/title>/i.test(html) ||
        !/>\s*Currency in EUR\s*</i.test(html) || !/>\s*XETRA\s*(?:-|<)/i.test(html)) {
        throw new Error('Unexpected listing, exchange or currency');
    }
    const table = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map(m => m[1])
        .find(s => /<th\b[^>]*>\s*Date\s*<\/th>/i.test(s) && /<th\b[^>]*>\s*Close\b/i.test(s));
    const head = table?.match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i)?.[1];
    const body = table?.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i)?.[1];
    const headers = head ? [...head.matchAll(/<th\b[^>]*>\s*([^<]+)/gi)].map(h => h[1].trim()) : [];
    const closeIndex = headers.indexOf('Close');
    if (!body || headers[0] !== 'Date' || closeIndex === -1) throw new Error('Missing close column');
    const [today, timeOfDay] = berlin.format(now).split(' ');
    const rows = new Map();
    for (const match of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const cells = [...match[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1].replace(/<[^>]*>/g, '').trim());
        const day = cells[0]?.match(/^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/);
        const price = cells[closeIndex];
        if (!day || !/^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d+$/.test(price ?? '')) continue;
        const month = months.indexOf(day[1]) + 1;
        const date = `${day[3]}-${String(month).padStart(2, '0')}-${day[2].padStart(2, '0')}`;
        const value = Number(price.replaceAll(',', ''));
        // Xetra regular close is 17:30 local; leave time for a delayed quote.
        if (isDate(date) && value > 0 && (date < today || date === today && timeOfDay >= '18:00')) rows.set(date, value);
    }
    if (rows.size < 2) throw new Error('No daily data');
    return [...rows].sort(([a],[b]) => a.localeCompare(b)).map(([time,value]) => ({time,value}));
}
function longPrices(payload, lastCompletedDay) {
    const row = payload?.chart?.result?.[0], meta = row?.meta;
    if (meta?.symbol !== 'VWCE.DE' || meta.currency !== 'EUR' || meta.fullExchangeName !== 'XETRA' ||
        !['1wk', '1d'].includes(meta.dataGranularity) || !Array.isArray(row.timestamp)) throw new Error('Unexpected VWCE chart');
    const closes = row.indicators?.quote?.[0]?.close;
    if (!Array.isArray(closes) || closes.length !== row.timestamp.length) throw new Error('Missing VWCE closes');
    const points = new Map();
    for (const [i, stamp] of row.timestamp.entries()) {
        const value = closes[i];
        if (!Number.isFinite(stamp) || stamp <= 0 || !Number.isFinite(value) || value <= 0) continue;
        const time = berlinDay(stamp * 1_000);
        if (time > lastCompletedDay) continue;
        // A weekly provider date marks the week, not a daily trading close.
        if (meta.dataGranularity === '1wk' && Date.parse(lastCompletedDay) - Date.parse(time) < 7 * 86400_000) continue;
        points.set(time, value);
    }
    if (points.size < 2) throw new Error('No long-range VWCE history');
    return {points: [...points].sort(([a], [b]) => a.localeCompare(b)).map(([time, value]) => ({time, value})),
        frequency: meta.dataGranularity === '1wk' ? 'weekly' : 'daily'};
}
function goldPrices(html) {
    const embedded = html.match(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
    const page = JSON.parse(embedded ?? 'null')?.props?.pageProps;
    const repurchase = page?.repurchasePrices;
    const updatedAt = repurchase?.DateUpdate;
    const stamp = typeof updatedAt === 'string' && updatedAt.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}(?:\.\d+)?$/);
    if (page?.selectedCurrency !== 'CZK' || !stamp || !isDate(stamp[1]) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(stamp[2])) {
        throw new Error('Unexpected dealer price list');
    }
    const table = repurchase.tables?.find(t => t.Currency === 'CZK' && t.GoodsForm === 3 && t.GoodsMotif === 1 && /Lady Fortuna/i.test(t.NameTable ?? ''));
    const item = table?.items?.find(i => Number(i.Weight) === 10);
    if (!item || ![item.PriceMetal, item.PremiumIbis, item.PremiumIplan, item.PriceTotal].every(integerMoney) ||
        item.PriceMetal <= 0 || Math.abs(item.PriceMetal + item.PremiumIbis + item.PremiumIplan - item.PriceTotal) > 0.01) {
        throw new Error('Missing or inconsistent exact product price');
    }
    const series = n => ({bar: n, gram: Math.round(n * 10) / 100});
    return {
        currency: 'CZK', weightGrams: 10, updatedAt, source: 'IBIS InGold', sourceUrl: GOLD_URL,
        metal: series(item.PriceMetal), total: series(item.PriceTotal),
        premiums: {ibis: item.PremiumIbis, iiplan: item.PremiumIplan}
    };
}
function createSpecialMarkets({request = globalThis.fetch, now = Date.now} = {}) {
    function cached(load, ttl, label) {
        let value, ts = -Infinity, retryAt = -Infinity, pending;
        return async () => {
            if (value && now() - ts < ttl) return {...value, stale: false};
            if (pending) return pending;
            if (now() < retryAt) {
                if (value) return {...value, stale: true};
                throw new MarketError(503, label);
            }
            pending = Promise.resolve().then(load).then(data => {
                value = data;
                ts = now();
                return {...value, stale: false};
            }).catch(() => {
                retryAt = now() + 5 * MINUTE;
                if (value) return {...value, stale: true};
                throw new MarketError(503, label);
            }).finally(() => { pending = undefined; });
            return pending;
        };
    }
    async function fetchSource(url, accept) {
        const response = await request(url, {
            signal: AbortSignal.timeout(10_000), redirect: 'error',
            headers: {Accept: accept, 'Accept-Language': 'en-US,en;q=0.8', 'User-Agent': 'Mozilla/5.0 (compatible; MarketPredict/1.1)'}
        });
        if (!response.ok) throw new Error('Source unavailable');
        return response;
    }
    const sourceError = 'Data pro VWCE se nepodařilo načíst ze zdroje Yahoo Finance.';
    const daily = cached(async () => ({points: dailyPrices(await (await fetchSource(VWCE_HISTORY_URL, 'text/html')).text(), now()), frequency: 'daily'}), 15 * MINUTE, sourceError);
    const long = cached(async () => {
        const lastCompletedDay = (await daily()).points.at(-1).time;
        return longPrices(await (await fetchSource(VWCE_LONG_URL, 'application/json')).json(), lastCompletedDay);
    }, 60 * MINUTE, 'Delší historii VWCE se nepodařilo načíst.');
    const gold = cached(async () => goldPrices(await (await fetchSource(GOLD_URL, 'text/html')).text()), 15 * MINUTE,
        'Výkupní ceník IBIS InGold je teď nedostupný. Zkus obnovit data později.');
    return {
        async quote() {
            const {points, stale} = await daily();
            const p = points.at(-1), previous = points.at(-2);
            return {symbol: 'VWCE', currency: 'EUR', price: p.value, day: p.time, source: VWCE_SOURCE,
                changePercent: (p.value / previous.value - 1) * 100, stale};
        },
        async history(frequency) {
            const {points, stale, frequency: actual} = await (frequency === 'weekly' ? long() : daily());
            return {symbol: 'VWCE', currency: 'EUR', points, frequency: actual,
                outputsize: frequency === 'weekly' ? 'full' : 'compact', first: points[0].time,
                last: points.at(-1).time, source: VWCE_SOURCE, stale};
        },
        gold
    };
}
module.exports = {createSpecialMarkets, dailyPrices, longPrices, goldPrices, GOLD_URL, VWCE_HISTORY_URL};
