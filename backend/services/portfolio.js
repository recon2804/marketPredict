const {MongoClient} = require('mongodb');
const {MarketError, isDate} = require('./marketServices');
const SCALE = 1_000_000n;
const asNumber = value => Number(value) / Number(SCALE);
const round = (n, d) => (n + d / 2n) / d;

function toUnits(raw, label, min, max) {
    if (!['string', 'number'].includes(typeof raw) || !/^\d{1,8}(?:\.\d{1,6})?$/.test(String(raw))) {
        throw new MarketError(400, `${label}: zadej číslo s nejvýše 6 desetinnými místy.`);
    }
    const [whole, fraction = ''] = String(raw).split('.');
    const result = BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, '0'));
    if (result < min || result > max * SCALE) throw new MarketError(400, `${label}: hodnota je mimo povolený rozsah.`);
    return String(result);
}
function validateTrade(body, hasSymbol, today = new Date().toISOString().slice(0, 10)) {
    const {symbol, side, date, quantity, price, fee = '0', id} = body ?? {};
    if (typeof symbol !== 'string' || !hasSymbol(symbol)) throw new MarketError(400, 'Vyber instrument z katalogu.');
    if (side !== 'buy' && side !== 'sell') throw new MarketError(400, 'Vyber nákup nebo prodej.');
    if (!isDate(date) || date > today) throw new MarketError(400, 'Datum obchodu musí být platné a nejpozději dnes.');
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new MarketError(400, 'Chybí identifikátor transakce.');
    const trade = {id, symbol, side, date, quantity: toUnits(quantity, 'Množství', 1n, 1_000_000n),
        price: toUnits(price, 'Cena', 1n, 1_000_000n), fee: toUnits(fee, 'Poplatek', 0n, 1_000_000n)};
    const gross = round(BigInt(trade.quantity) * BigInt(trade.price), SCALE);
    if (!gross) throw new MarketError(400, 'Hodnota transakce je příliš malá.');
    if (side === 'sell' && BigInt(trade.fee) > gross) throw new MarketError(400, 'Poplatek nesmí převyšovat výnos z prodeje.');
    return trade;
}

function summarize(trades) {
    let quantity = 0n, openCost = 0n, realized = 0n;
    for (const t of [...trades].sort((a, b) => a.date.localeCompare(b.date) || a.sequence - b.sequence)) {
        const q = BigInt(t.quantity), gross = round(q * BigInt(t.price), SCALE), fee = BigInt(t.fee);
        if (t.side === 'buy') {
            quantity += q;
            openCost += gross + fee;
        } else {
            if (q > quantity) throw new MarketError(409, 'K datu některého prodeje není v portfoliu dost kusů.');
            const assignedCost = round(openCost * q, quantity);
            realized += gross - fee - assignedCost;
            quantity -= q;
            openCost -= assignedCost;
        }
    }
    return {quantity: asNumber(quantity), openCost: asNumber(openCost), realized: asNumber(realized),
        averageCost: quantity ? Number(openCost) / Number(quantity) : null};
}
function publicTrade(t) {
    return {id: t.id, symbol: t.symbol, side: t.side, date: t.date,
        quantity: asNumber(BigInt(t.quantity)), price: asNumber(BigInt(t.price)), fee: asNumber(BigInt(t.fee))};
}
function createPortfolioStore(collection) {
    return {
        async list() {
            const docs = await collection.find().toArray();
            return {
                positions: docs.map(d => ({symbol: d._id, ...summarize(d.trades)})).sort((a, b) => a.symbol.localeCompare(b.symbol)),
                trades: docs.flatMap(d => d.trades).sort((a, b) => b.date.localeCompare(a.date) || b.recorded.localeCompare(a.recorded) || b.sequence - a.sequence).map(publicTrade)
            };
        },
        async add(trade) {
            for (let attempt = 0; attempt < 8; attempt++) {
                const doc = await collection.findOne({_id: trade.symbol});
                const exists = doc?.trades.find(t => t.id === trade.id);
                if (exists) {
                    if (Object.entries(trade).some(([key, value]) => exists[key] !== value)) {
                        throw new MarketError(409, 'Identifikátor už existuje pro jinou transakci.');
                    }
                    return {trade: publicTrade(exists), created: false};
                }
                const revision = (doc?.revision ?? 0) + 1;
                if (revision > 5000) throw new MarketError(409, 'Dosažen limit 5 000 transakcí na instrument.');
                const prior = doc?.trades ?? [];
                const saved = {...trade, sequence: revision, recorded: new Date().toISOString()};
                summarize([...prior, saved]);
                if (!doc) {
                    try {
                        await collection.insertOne({_id: trade.symbol, revision, trades: [saved]});
                    } catch (e) {
                        if (e.code === 11000) continue;
                        throw e;
                    }
                } else {
                    const result = await collection.updateOne({_id: trade.symbol, revision: doc.revision},
                        {$set: {revision}, $push: {trades: saved}});
                    if (!result.modifiedCount) continue;
                }
                return {trade: publicTrade(saved), created: true};
            }
            throw new MarketError(409, 'Portfolio se právě mění. Zkus akci znovu.');
        }
    };
}
function portfolioConnection(uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/marketpredict') {
    const client = new MongoClient(uri, {serverSelectionTimeoutMS: 2000});
    return {store: createPortfolioStore(client.db().collection('positions_v1')), close: () => client.close()};
}
module.exports = {validateTrade, summarize, portfolioConnection, createPortfolioStore};
