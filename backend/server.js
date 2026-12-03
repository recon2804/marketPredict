const {join, dirname} = require('node:path');
const express = require('express');
const {instruments, catalog} = require('./data/instruments');
const {createMarketService, MarketError} = require('./services/marketServices');
const {analyze} = require('./services/analytics');
const {createSpecialMarkets} = require('./services/specialMarkets');
const {portfolioConnection, validateTrade} = require('./services/portfolio');

function createApp({market = createMarketService(), special = createSpecialMarkets(), portfolio} = {}) {
    const app = express();
    app.disable('x-powered-by');
    // Personal app only. Reject external hostnames and cross-origin writes.
    app.use((req, res, next) => {
        if (!['localhost', '127.0.0.1', '[::1]'].includes(req.hostname)) return res.sendStatus(403);
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            const origin = req.get('origin');
            if (origin && origin !== `http://${req.get('host')}`) return res.sendStatus(403);
        }
        res.set('X-Content-Type-Options', 'nosniff');
        res.set('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
        next();
    });
    app.use('/api', (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    }, express.json({limit: '8kb'}));

    function instrument(symbol) {
        const item = catalog.get(symbol.toUpperCase());
        if (!item) throw new MarketError(404, 'Instrument není v katalogu.');
        return item;
    }
    app.get('/api/health', (req, res) => res.json({status: 'ok', application: 'MarketPredict', version: '1.1'}));
    app.get('/api/markets', (req, res) => res.json(instruments));
    app.get('/api/markets/:symbol', (req, res) => res.json(instrument(req.params.symbol)));
    app.get('/api/markets/:symbol/quote', async (req, res) => {
        const item = instrument(req.params.symbol);
        const quote = item.symbol === 'VWCE' ? await special.quote() : await market.quote(item.symbol);
        res.json({...quote, currency: item.currency});
    });
    app.get('/api/markets/:symbol/history', async (req, res) => {
        const frequency = req.query.frequency ?? 'daily';
        if (!['daily', 'weekly'].includes(frequency)) throw new MarketError(400, 'Neplatná frekvence historie.');
        const item = instrument(req.params.symbol);
        const history = item.symbol === 'VWCE' ? await special.history(frequency) : await market.history(item.symbol, frequency);
        res.json({...history, currency: item.currency, analytics: frequency === 'daily' ? analyze(history.points) : null});
    });
    app.get('/api/gold/lady-fortuna-10g', async (req, res) => res.json(await special.gold()));
    app.get('/api/portfolio', async (req, res) => res.json(await portfolioOperation(() => portfolio.list())));
    app.post('/api/portfolio/trades', async (req, res) => {
        if (!req.is('application/json')) throw new MarketError(415, 'Požadavek musí být ve formátu JSON.');
        const trade = validateTrade(req.body, symbol => catalog.get(symbol)?.portfolioEligible === true);
        const result = await portfolioOperation(() => portfolio.add(trade));
        res.status(result.created ? 201 : 200).json(result.trade);
    });
    app.use('/api', (req, res) => res.status(404).json({error: 'Tato adresa neexistuje.'}));
    app.get('/vendor/chart.js', (req, res) => res.sendFile(join(dirname(require.resolve('lightweight-charts')), 'dist/lightweight-charts.standalone.production.js')));
    app.use(express.static(join(__dirname, '../frontend')));
    app.use((error, req, res, next) => {
        if (res.headersSent) return next(error);
        const status = error instanceof MarketError ? error.status : error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
        const message = error instanceof MarketError ? error.message :
            status === 413 ? 'Požadavek je příliš velký.' : status === 400 ? 'Neplatný požadavek.' : 'Chyba serveru.';
        if (status === 500) console.error('Chyba požadavku:', error.name);
        res.status(status).json({error: message});
    });
    return app;
}
async function portfolioOperation(fn) {
    try { return await fn(); }
    catch (e) {
        if (e instanceof MarketError) throw e;
        console.error('Portfolio / MongoDB:', e.name);
        throw new MarketError(503, 'Portfolio není dostupné. Zkontroluj, že MongoDB běží a připojení je nastavené.');
    }
}
if (require.main === module) {
    try { process.loadEnvFile(join(__dirname, '.env')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    const port = Number(process.env.PORT ?? 3000);
    const {store, close} = portfolioConnection();
    const app = createApp({portfolio: store});
    const server = app.listen(port, '127.0.0.1', () => console.log(`MarketPredict: http://127.0.0.1:${server.address().port}`));
    const shutdown = () => server.close(async () => {await close();});
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
}
module.exports = {createApp};
