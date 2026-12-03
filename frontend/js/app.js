import {api} from './api.js';
import {monthStart} from './periods.mjs';
import {tradeId} from './tradeId.mjs';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const currencies = new Map(['USD', 'EUR', 'CZK'].map(code => [code,
    new Intl.NumberFormat('cs-CZ', {style: 'currency', currency: code})]));
const numeric = new Intl.NumberFormat('cs-CZ', {maximumFractionDigits: 6});
const percent = new Intl.NumberFormat('cs-CZ', {style: 'percent', maximumFractionDigits: 1});
const formatMoney = (n, code = 'USD') => Number.isFinite(n) && currencies.has(code) ? currencies.get(code).format(n) : '—';
const localDate = () => {
    const d = new Date();
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(x => String(x).padStart(2, '0')).join('-');
};

let catalog = [], selected = 'AAPL', filter = 'all', period = '1M', history, weekly, weeklyState, portfolio, activeHistory;
let quoteGeneration = 0, pendingSubmission = null, submitting = false;
const quotes = new Map(), quoteErrors = new Map();

function textEl(tag, content, className) {
    const element = document.createElement(tag);
    element.textContent = content;
    if (className) element.className = className;
    return element;
}
function metrics(el, pairs) {
    el.replaceChildren(...pairs.map(([label, value]) => {
        const item = document.createElement('div');
        item.append(textEl('dt', label), textEl('dd', value));
        return item;
    }));
}
function table(el, rows, empty) {
    if (!rows.length) {
        const tr = document.createElement('tr'), cell = textEl('td', empty, 'muted');
        cell.colSpan = 6;
        tr.append(cell);
        el.replaceChildren(tr);
        return;
    }
    el.replaceChildren(...rows.map(fields => {
        const tr = document.createElement('tr');
        for (const cell of fields) tr.append(textEl('td', cell));
        return tr;
    }));
}

function applyFilter(next, syncHash = true) {
    filter = next;
    if (syncHash) window.location.hash = {all: '#dashboard', stock: '#stocks', etf: '#etf'}[filter];
    $$('[data-filter]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.filter === filter)));
    renderCatalog();
}
function renderCatalog() {
    const query = $('#market-search-input').value.trim().toLowerCase();
    const listed = catalog.filter(x => (filter === 'all' || x.type === filter) && (x.name.toLowerCase().includes(query) || x.symbol.toLowerCase().includes(query)));
    $('#market-count').textContent = `${listed.length} instrumentů`;
    const content = $('#market-content');
    const focused = document.activeElement?.dataset.symbol;
    content.replaceChildren(...listed.map(item => {
        const button = textEl('button', '', 'market-card');
        button.type = 'button';
        button.dataset.symbol = item.symbol;
        button.setAttribute('aria-pressed', String(item.symbol === selected));
        const quote = quotes.get(item.symbol);
        const change = quote ? percent.format(quote.changePercent / 100) : '';
        const status = quote ? `${quote.day} · ${change}${quote.source ? ' · ' + quote.source : ''}${quote.stale ? ' · uložená cena' : ''}` :
            quoteErrors.has(item.symbol) ? 'Cena není dostupná' : 'Načítám cenu…';
        button.append(textEl('strong', item.symbol), textEl('span', item.exchange ? `${item.name} · ${item.exchange}` : item.name, 'muted'),
            textEl('b', formatMoney(quote?.price, item.currency)), textEl('small', status, 'muted'));
        return button;
    }));
    if (!listed.length) content.append(textEl('p', 'Žádné výsledky.', 'muted'));
    if (focused) [...content.querySelectorAll('button')].find(x => x.dataset.symbol === focused)?.focus({preventScroll: true});
    const message = $('#market-status');
    message.textContent = !quotes.size && quoteErrors.size ? quoteErrors.values().next().value :
        quoteErrors.size ? 'Některé ceny nejsou dostupné. Zobrazené ceny mají datum seance.' : '';
    message.hidden = !message.textContent;
}
async function loadQuotes() {
    const generation = ++quoteGeneration;
    quoteErrors.clear();
    renderCatalog();
    await Promise.all(catalog.map(async item => {
        try {
            const quote = await api(`/markets/${item.symbol}/quote`);
            if (generation === quoteGeneration) quotes.set(item.symbol, quote);
        } catch (e) {
            if (generation !== quoteGeneration) return;
            if (quotes.has(item.symbol)) quotes.set(item.symbol, {...quotes.get(item.symbol), stale: true});
            quoteErrors.set(item.symbol, e.message);
        }
        if (generation === quoteGeneration) { renderCatalog(); renderPortfolio(); }
    }));
}

const colors = {price: '#38bdf8', fast: '#fbbf24', slow: '#a78bfa'};
const chartHost = $('#price-chart');
const chart = window.LightweightCharts?.createChart(chartHost, {
    autoSize: true, height: 330,
    layout: {background: {color: '#0f172a'}, textColor: '#a7b7d0', attributionLogo: true},
    grid: {vertLines: {color: '#1e293b'}, horzLines: {color: '#1e293b'}},
    rightPriceScale: {borderColor: '#334155'}, timeScale: {borderColor: '#334155'}
});
const series = chart && Object.values(colors).map(color => chart.addLineSeries({color, lineWidth: 2, priceLineVisible: false}));
function needsWeekly() {
    if (!history || history.outputsize !== 'compact') return false;
    if (history.symbol === 'VWCE') return period === 'ALL';
    const min = monthStart(history.last, period);
    return period === 'ALL' || history.points.length >= 100 && min && history.first > min;
}
function renderBeta(beta) {
    const status = $('#prediction-status');
    const cards = $('#beta-results');
    cards.replaceChildren();
    if (!beta) {
        status.textContent = 'Pro tento instrument nejsou k dispozici ověřitelná denní data pro betu.';
        return;
    }
    status.textContent = [selected, beta.asOf && `data do ${beta.asOf}`, beta.source].filter(Boolean).join(' · ');
    const labels = {buy: 'Nákup', sell: 'Prodej', wait: 'Vyčkat'};
    const reasons = {
        up: 'Model odhaduje růst s pravděpodobností alespoň 60 %.',
        down: 'Model odhaduje růst s pravděpodobností nejvýše 40 %.',
        'insufficient-history': 'Není dost denních cen pro spolehlivě vyhodnotitelný historický test.',
        stale: 'Poslední data jsou zastaralá nebo se jejich obnovení nezdařilo.',
        benchmark: 'Model v historickém testu dostatečně nepřekonal jednoduché srovnání nebo mu chybí příklady obou směrů.',
        uncertain: 'Odhad je příliš blízko 50 %, proto model nedává signál.'
    };
    const score = new Intl.NumberFormat('cs-CZ', {minimumFractionDigits: 3, maximumFractionDigits: 3});
    for (const result of beta.results) {
        const card = textEl('article', '', 'beta-card');
        const title = textEl('h3', result.horizon === 1 ? 'Příští obchodní seance' : 'Za 5 obchodních seancí');
        const signal = textEl('strong', labels[result.signal], 'beta-signal');
        signal.dataset.signal = result.signal;
        const probability = Number.isFinite(result.probabilityUp) ? percent.format(result.probabilityUp) : '—';
        const ev = result.evaluation;
        const stats = document.createElement('dl');
        stats.className = 'metrics';
        const values = [['Modelový odhad růstu', probability]];
        if (ev) values.push(
            ['Trefnost směru · model vs. srovnání', `${percent.format(ev.accuracy)} / ${percent.format(ev.baselineAccuracy)}`],
            ['Brierova chyba · model vs. srovnání', `${score.format(ev.brier)} / ${score.format(ev.baselineBrier)}`]
        );
        metrics(stats, values);
        card.append(title, signal, textEl('p', reasons[result.reason] ?? '', 'muted'), stats);
        if (ev) card.append(textEl('p', `Historický test: ${ev.samples} odhadů · ${ev.from} až ${ev.to}`, 'muted'));
        cards.append(card);
    }
}
function draw() {
    $$('[data-period]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.period === period)));
    if (!history) {
        series?.forEach(s => s.setData([]));
        chartHost.hidden = true;
        metrics($('#indicators'), []);
        metrics($('#prediction-metrics'), []);
        $('#legacy-prediction-status').textContent = '';
        $('#beta-results').replaceChildren();
        return;
    }
    chartHost.hidden = !chart;
    const min = monthStart(history.last, period);
    const visible = points => min ? points.filter(p => p.time >= min) : points;
    const needsLong = needsWeekly();
    const chartData = needsLong && weekly ? weekly : history;
    const isWeekly = chartData.frequency === 'weekly';
    const currency = history.currency;
    chart?.applyOptions({localization: {priceFormatter: price => formatMoney(price, currency)}});
    const dates = visible(chartData.points);
    const {sma20, sma50, rsi, experiment} = history.analytics ?? {sma20: [], sma50: [], rsi: []};
    [dates, isWeekly ? [] : visible(sma20), isWeekly ? [] : visible(sma50)].forEach((list, i) => series?.[i].setData(list));
    if (chart && dates.length) chart.timeScale().fitContent();
    const start = dates[0]?.time ?? history.first;
    $('#chart-status').textContent = [
        `${start} až ${chartData.last} · ${dates.length} ${isWeekly ? 'týdenních hodnot' : 'denních hodnot'} · ${chartData.source}`,
        isWeekly ? 'Pro delší období graf používá týdenní závěry. Indikátory níže vycházejí z denních cen.' : '',
        needsLong && !weekly ? (weeklyState === 'error'
            ? 'Delší historii se nepodařilo načíst. Graf zobrazuje jen dostupné denní ceny.'
            : 'Načítám delší týdenní historii…') : '',
        chartData.stale ? 'Zobrazuji uložená data, obnovení se nezdařilo.' : '',
        chart ? '' : 'Graf se nepodařilo spustit.'
    ].filter(Boolean).join(' ');
    const last = list => list.at(-1)?.value;
    metrics($('#indicators'), [
        ['Poslední závěr', formatMoney(last(history.points), currency)],
        ['SMA 20', formatMoney(last(sma20), currency)], ['SMA 50', formatMoney(last(sma50), currency)],
        ['RSI 14', rsi.length ? last(rsi).toFixed(1) : '—']
    ]);
    renderBeta(history.beta);
    $('#legacy-prediction-status').textContent = experiment
        ? `${selected} · ${experiment.observations} vyhodnocených seancí (${experiment.first} až ${experiment.last})`
        : 'Historie je pro srovnání příliš krátká.';
    metrics($('#prediction-metrics'), experiment ? [
        ['Výstup pravidla pro příští seanci', experiment.nextDirection === 'up' ? 'Růst' : 'Bez růstu'],
        ['Historická úspěšnost pravidla', percent.format(experiment.directionAccuracy)],
        ['Referenční úspěšnost', percent.format(experiment.baselineAccuracy)]
    ] : []);
}
async function loadWeeklyIfNeeded() {
    if (!needsWeekly() || weeklyState) return;
    const controller = activeHistory;
    weeklyState = 'loading';
    try {
        const data = await api(`/markets/${selected}/history?frequency=weekly`, {signal: controller.signal});
        if (controller !== activeHistory) return;
        weekly = data;
        weeklyState = 'done';
    } catch (e) {
        if (controller !== activeHistory || e.name === 'AbortError') return;
        weeklyState = 'error';
    }
    draw();
}
async function loadHistory() {
    activeHistory?.abort();
    const controller = new AbortController();
    activeHistory = controller;
    const symbol = selected;
    history = null;
    weekly = weeklyState = null;
    const item = catalog.find(x => x.symbol === symbol);
    $('#chart-title').textContent = item ? [item.symbol, item.name, item.currency, item.isin].filter(Boolean).join(' · ') : symbol;
    $('#chart-status').textContent = 'Načítám historická data…';
    $('#prediction-status').textContent = 'Čekám na historická data…';
    draw();
    try {
        const data = await api(`/markets/${symbol}/history`, {signal: controller.signal});
        if (activeHistory !== controller) return;
        history = data;
        draw();
        void loadWeeklyIfNeeded();
    } catch (e) {
        if (activeHistory !== controller || e.name === 'AbortError') return;
        $('#chart-status').textContent = e.message;
        $('#prediction-status').textContent = 'Bez historických dat nelze vyhodnotit predikci.';
    }
}

function renderPortfolio() {
    const vm = portfolio?.positions.map(p => {
        const quote = quotes.get(p.symbol);
        const priced = quote && p.quantity > 0;
        return {...p, quote, value: priced ? quote.price * p.quantity : null};
    }) ?? [];
    const open = vm.filter(p => p.quantity > 0);
    const marked = open.filter(p => p.value !== null);
    const sum = (rows, key) => rows.reduce((acc, p) => acc + p[key], 0);
    const total = sum(marked, 'value');
    const prefix = marked.length === open.length ? '' : 'Oceněná část · ';
    metrics($('#portfolio-metrics'), portfolio ? [
        ['Otevřené pozice', open.length],
        [prefix + 'tržní hodnota', !open.length || marked.length ? formatMoney(total) : '—'],
        [prefix + 'nerealizovaný výsledek', !open.length || marked.length ? formatMoney(total - sum(marked, 'openCost')) : '—'],
        ['Realizovaný výsledek', formatMoney(sum(vm, 'realized'))]
    ] : []);
    table($('#positions'), vm.map(p => [
        p.symbol, numeric.format(p.quantity), formatMoney(p.averageCost),
        p.value === null ? '—' : `${formatMoney(p.value)} · ${p.quote.day}${p.quote.stale ? ' (uložená)' : ''}`,
        formatMoney(p.value === null ? null : p.value - p.openCost), formatMoney(p.realized)
    ]), portfolio ? 'Zatím žádné pozice.' : 'Pozice nejsou dostupné.');
    table($('#trades'), portfolio?.trades.map(t => [t.date, t.symbol, t.side === 'buy' ? 'Nákup' : 'Prodej',
        numeric.format(t.quantity), formatMoney(t.price), formatMoney(t.fee)]) ?? [], portfolio ? 'Zatím žádné transakce.' : 'Transakce nejsou dostupné.');
}
async function loadPortfolio(successMessage = '') {
    try {
        portfolio = await api('/portfolio');
        $('#portfolio-status').textContent = successMessage;
    } catch (e) {
        portfolio = null;
        $('#portfolio-status').textContent = (successMessage ? successMessage + ' ' : '') + e.message;
    }
    $('#trade-fields').disabled = !portfolio || !catalog.length || submitting;
    renderPortfolio();
}
async function loadCatalog() {
    try {
        catalog = await api('/markets');
    } catch (e) {
        $('#market-status').textContent = e.message;
        $('#market-status').hidden = false;
        return;
    }
    const select = $('#trade-form [name="symbol"]');
    select.replaceChildren(...catalog.filter(item => item.portfolioEligible !== false).map(item => new Option(`${item.symbol} · ${item.name}`, item.symbol)));
    $('#trade-fields').disabled = !portfolio || submitting;
    renderCatalog();
}
function route() {
    const hash = window.location.hash || '#dashboard';
    $$('nav a').forEach(a => {
        if (a.hash === hash) a.setAttribute('aria-current', 'location');
        else a.removeAttribute('aria-current');
    });
    if (['#dashboard', '#stocks', '#etf'].includes(hash)) {
        applyFilter({'#dashboard': 'all', '#stocks': 'stock', '#etf': 'etf'}[hash], false);
        if (hash !== '#dashboard') $('#dashboard').scrollIntoView();
    }
}
let goldGeneration = 0;
async function loadGold() {
    const generation = ++goldGeneration;
    const status = $('#gold-status');
    status.textContent = 'Načítám výkupní ceník…';
    try {
        const price = await api('/gold/lady-fortuna-10g');
        if (generation !== goldGeneration) return;
        const money = n => formatMoney(n, price.currency);
        metrics($('#gold-metrics'), [
            ['Celková ceníková cena za 10 g', money(price.total.bar)],
            ['Celková ceníková cena za 1 g', money(price.total.gram)],
            ['Cena kovu bez prémií za 10 g', money(price.metal.bar)],
            ['Cena kovu bez prémií za 1 g', money(price.metal.gram)]
        ]);
        const [date, time] = price.updatedAt.split('T');
        const [year, month, day] = date.split('-').map(Number);
        status.textContent = `${price.source} · ceník z ${day}. ${month}. ${year} v ${time.slice(0, 5)} · prémie za slitek: IBIS ${money(price.premiums.ibis)}, iiplan® ${money(price.premiums.iiplan)}.${price.stale ? ' Zobrazuji poslední uložený ceník.' : ''}`;
    } catch (e) {
        if (generation !== goldGeneration) return;
        metrics($('#gold-metrics'), []);
        status.textContent = e.message;
    }
}
async function refresh() {
    void loadGold();
    if (!catalog.length) await loadCatalog();
    if (catalog.length) { void loadHistory(); void loadQuotes(); }
    void loadPortfolio();
}

$('#market-search-input').addEventListener('input', renderCatalog);
$$('[data-filter]').forEach(button => button.addEventListener('click', () => applyFilter(button.dataset.filter)));
$$('[data-period]').forEach(button => button.addEventListener('click', () => { period = button.dataset.period; draw(); void loadWeeklyIfNeeded(); }));
$('#market-content').addEventListener('click', event => {
    const target = event.target.closest('[data-symbol]');
    if (!target) return;
    selected = target.dataset.symbol;
    renderCatalog();
    void loadHistory();
});
$('#retry').addEventListener('click', refresh);
window.addEventListener('hashchange', route);
const form = $('#trade-form');
form.elements.date.value = form.elements.date.max = localDate();
form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitting) return;
    const data = Object.fromEntries(new FormData(form));
    const signature = JSON.stringify(data);
    if (pendingSubmission?.signature !== signature) pendingSubmission = {signature, id: tradeId()};
    submitting = true;
    $('#trade-fields').disabled = true;
    $('#portfolio-status').textContent = 'Ukládám transakci…';
    try {
        await api('/portfolio/trades', {
            method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...data, id: pendingSubmission.id})
        });
        pendingSubmission = null;
        form.reset();
        form.elements.date.value = localDate();
        await loadPortfolio('Transakce byla zapsána.');
    } catch (e) {
        $('#portfolio-status').textContent = e.message;
    } finally {
        submitting = false;
        $('#trade-fields').disabled = !portfolio;
    }
});
route();
void refresh();
