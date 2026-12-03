const {readFile, mkdir, writeFile, rename} = require('node:fs/promises');
const {join, dirname} = require('node:path');
const DATA_DIR = join(__dirname, '../storage');
const TTL = 15 * 60 * 1000;

class MarketError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function createMarketService({
    apiKey = process.env.ALPHA_VANTAGE_API_KEY?.trim(),
    outputsize = process.env.ALPHA_VANTAGE_OUTPUTSIZE === 'full' ? 'full' : 'compact',
    limit = Number(process.env.ALPHA_VANTAGE_DAILY_LIMIT || 25),
    quotaPath = join(DATA_DIR, 'alpha-vantage-quota.json'),
    clock = Date.now, request = globalThis.fetch
} = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Neplatný denní limit Alpha Vantage.');
    const cache = new Map(), pending = new Map();
    let queue = Promise.resolve();
    let backedOffUntil = 0;
    async function reserve() {
        const date = new Date(clock()).toISOString().slice(0, 10);
        let count = 0;
        try {
            const saved = JSON.parse(await readFile(quotaPath, 'utf8'));
            if (!/^\d{4}-\d{2}-\d{2}$/.test(saved.date) || saved.date > date ||
                !Number.isSafeInteger(saved.count) || saved.count < 0) throw new Error('Invalid quota state');
            if (saved.date === date) count = saved.count;
        } catch (e) {
            if (e.code !== 'ENOENT') throw new MarketError(503, 'Stav kvóty nelze přečíst. Volání poskytovateli je pozastaveno.');
        }
        if (count >= limit) throw new MarketError(429, 'Denní kvóta Alpha Vantage je vyčerpaná.');
        try {
            await mkdir(dirname(quotaPath), {recursive: true});
            await writeFile(quotaPath + '.tmp', JSON.stringify({date, count: count + 1}), {mode: 0o600});
            await rename(quotaPath + '.tmp', quotaPath);
        } catch {
            throw new MarketError(503, 'Stav kvóty nelze uložit. Volání poskytovateli je pozastaveno.');
        }
    }

    async function fetchAlpha(parameters) {
        if (!apiKey) throw new MarketError(503, 'Tržní data vyžadují klíč Alpha Vantage v nastavení serveru.');
        if (clock() < backedOffUntil) throw new MarketError(429, 'Poskytovatel dočasně omezuje požadavky.');
        await reserve();
        const url = new URL('https://www.alphavantage.co/query');
        url.search = new URLSearchParams({...parameters, apikey: apiKey}).toString();
        let response, raw;
        try {
            response = await request(url, {signal: AbortSignal.timeout(12000)});
            if (response.status === 429) {
                backedOffUntil = clock() + 60_000;
                throw new MarketError(429, 'Poskytovatel dočasně omezuje požadavky.');
            }
            if (!response.ok) throw new Error();
            raw = await response.json();
        } catch (e) {
            if (e instanceof MarketError) throw e;
            throw new MarketError(502, 'Alpha Vantage teď neodpovídá platnými daty.');
        }
        const note = raw?.Note || raw?.Information;
        if (note && /limit|frequency|rate\s*limit/i.test(note)) {
            backedOffUntil = clock() + 60_000;
            throw new MarketError(429, 'Poskytovatel dočasně omezuje požadavky.');
        }
        if (note || raw?.['Error Message']) throw new MarketError(502, 'Alpha Vantage tento požadavek nepovolil. Zkontroluj klíč a tarif.');
        return raw;
    }

    function get(kind, symbol, load) {
        const key = kind + ':' + symbol;
        const prior = cache.get(key);
        if (prior && clock() - prior.at < TTL) return Promise.resolve({...prior.data, stale: false});
        if (pending.has(key)) return pending.get(key);
        const run = queue.then(load);
        queue = run.catch(() => {});
        const result = run.then(data => {
            cache.set(key, {at: clock(), data});
            return {...data, stale: false};
        }).catch(e => {
            if (prior) return {...prior.data, stale: true};
            throw e;
        }).finally(() => pending.delete(key));
        pending.set(key, result);
        return result;
    }

    return {
        quote: symbol => get('quote', symbol, async () => {
            const raw = await fetchAlpha({function: 'GLOBAL_QUOTE', symbol});
            const q = raw?.['Global Quote'];
            const price = num(q?.['05. price']);
            const day = q?.['07. latest trading day'];
            const rawChange = q?.['10. change percent'];
            const changePercent = num(typeof rawChange === 'string' ? rawChange.replace(/%$/, '') : rawChange);
            if (!(price > 0) || !isDate(day) || !Number.isFinite(changePercent)) throw new MarketError(502, 'Cena není dostupná.');
            return {symbol, price, day, changePercent};
        }),
        history: (symbol, frequency = 'daily') => get(frequency, symbol, async () => {
            const weekly = frequency === 'weekly';
            const params = {function: weekly ? 'TIME_SERIES_WEEKLY' : 'TIME_SERIES_DAILY', symbol};
            if (!weekly && outputsize === 'full') params.outputsize = 'full';
            const raw = await fetchAlpha(params);
            const points = Object.entries(raw?.[weekly ? 'Weekly Time Series' : 'Time Series (Daily)'] ?? {}).map(([time, row]) => ({
                time, value: num(row?.['4. close'])
            })).filter(row => isDate(row.time) && row.value > 0).sort((a, b) => a.time.localeCompare(b.time));
            if (!points.length) throw new MarketError(502, 'Historie není dostupná.');
            return {symbol, points, frequency, outputsize: weekly ? 'full' : outputsize, first: points[0].time, last: points.at(-1).time, source: 'Alpha Vantage'};
        })
    };
}
function num(x) { return (typeof x === 'number' || typeof x === 'string' && x.trim()) ? Number(x) : NaN; }
function isDate(x) {
    if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
    const parsed = new Date(x);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === x;
}
module.exports = { createMarketService, MarketError, isDate };
