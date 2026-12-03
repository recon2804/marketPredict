const {isDate} = require('./marketServices');
const MODEL = 'logistic-v1';
const RULES = [
    {horizon: 1, minTraining: 45, maxTests: 30},
    {horizon: 5, minTraining: 65, maxTests: 25}
];
const MIN_TESTS = 20;
const WINDOW = 20;
const DAY = 86_400_000;
const cache = new WeakMap();
const clip = (value, limit) => Math.max(-limit, Math.min(limit, value));

function features(close, index) {
    const price = close[index];
    const returns = Array.from({length: WINDOW}, (_, j) => Math.log(close[index - j] / close[index - j - 1]));
    const average = returns.reduce((a, b) => a + b, 0) / WINDOW;
    const volatility = Math.sqrt(returns.reduce((a, b) => a + (b - average) ** 2, 0) / WINDOW);
    const sma = close.slice(index - WINDOW + 1, index + 1).reduce((a, b) => a + b, 0) / WINDOW;
    return [
        1,
        clip(returns[0] * 50, 4),
        clip(Math.log(price / close[index - 5]) * 25, 4),
        clip(Math.log(price / close[index - 20]) * 12.5, 4),
        clip(Math.log(price / sma) * 25, 4),
        clip(volatility * 50, 4)
    ];
}
function predict(weights, x) {
    let logit = 0;
    for (let j = 0; j < weights.length; ++j) logit += weights[j] * x[j];
    return 1 / (1 + Math.exp(-clip(logit, 30)));
}

function learn(samples, x) {
    const weights = new Float64Array(x.length), gradient = new Float64Array(x.length);
    let positives = 0;
    for (const s of samples) positives += s.y;
    for (let step = 0; step < 100; step++) {
        gradient.fill(0);
        for (const s of samples) {
            const error = predict(weights, s.x) - s.y;
            for (let j = 0; j < weights.length; ++j) gradient[j] += error * s.x[j];
        }
        for (let j = 0; j < weights.length; ++j) {
            weights[j] -= 0.1 * (gradient[j] / samples.length + (j ? 0.08 * weights[j] : 0));
        }
    }
    return {
        probability: predict(weights, x),
        baseline: (positives + 1) / (samples.length + 2),
        balanced: Math.min(positives, samples.length - positives) >= 8
    };
}

function evaluate(points, vectors, {horizon, minTraining, maxTests}) {
    const last = points.length - 1;
    const lastEvaluated = last - horizon;
    const samples = [];
    for (let origin = WINDOW; origin <= lastEvaluated; origin++) {
        const target = origin + horizon;
        samples.push({target, x: vectors[origin], y: Number(points[target].value > points[origin].value)});
    }
    // A label may be used only after its full prediction horizon has elapsed.
    const trainingAt = origin => samples.slice(Math.max(0, origin - horizon - WINDOW + 1 - 504),
        Math.max(0, origin - horizon - WINDOW + 1));
    const evals = [];
    for (let origin = lastEvaluated; origin >= WINDOW && evals.length < maxTests; origin -= horizon) {
        const training = trainingAt(origin);
        if (training.length < minTraining) break;
        const actual = samples[origin - WINDOW].y;
        evals.push({origin, target: origin + horizon, actual, ...learn(training, vectors[origin])});
    }
    if (evals.length < MIN_TESTS) return {horizon, status: 'insufficient-history', samples: evals.length};
    const liveTraining = trainingAt(last);
    const result = learn(liveTraining, vectors[last]);
    const average = fn => evals.reduce((sum, row) => sum + fn(row), 0) / evals.length;
    return {
        horizon,
        status: 'ok',
        probabilityUp: result.probability,
        baselineProbability: result.baseline,
        balanced: result.balanced,
        evaluation: {
            samples: evals.length, from: points[evals.at(-1).target].time, to: points[evals[0].target].time,
            brier: average(r => (r.probability - r.actual) ** 2),
            baselineBrier: average(r => (r.baseline - r.actual) ** 2),
            accuracy: average(r => Number((r.probability >= 0.5) === Boolean(r.actual))),
            baselineAccuracy: average(r => Number((r.baseline >= 0.5) === Boolean(r.actual)))
        }
    };
}

function gate(result, fresh) {
    if (!fresh) return {...result, probabilityUp: null, baselineProbability: null, signal: 'wait', reason: 'stale'};
    if (result.status !== 'ok') return {...result, signal: 'wait', reason: result.status};
    const {evaluation: ev, probabilityUp: p} = result;
    if (!result.balanced || ev.baselineBrier - ev.brier < 0.01 || ev.accuracy < ev.baselineAccuracy) {
        return {...result, signal: 'wait', reason: 'benchmark'};
    }
    if (p >= 0.60) return {...result, signal: 'buy', reason: 'up'};
    if (p <= 0.40) return {...result, signal: 'sell', reason: 'down'};
    return {...result, signal: 'wait', reason: 'uncertain'};
}

function betaForecast(history, now = Date.now()) {
    if (!history || history.frequency !== 'daily' || !Array.isArray(history.points)) return null;
    const original = history.points;
    const asOf = original.at(-1)?.time ?? null;
    const ageDays = (Date.parse(new Date(now).toISOString().slice(0,10)) - Date.parse(asOf)) / DAY;
    const fresh = !history.stale && ageDays >= 0 && ageDays <= 5;
    let results = cache.get(original);
    if (!results) {
        const points = original.slice(-755);
        const valid = points.every((p, i) => isDate(p.time) && Number.isFinite(p.value) && p.value > 0 &&
            (!i || p.time > points[i - 1].time));
        if (!valid) return null;
        const close = points.map(p => p.value);
        const vectors = close.map((_, i) => i >= WINDOW ? features(close, i) : null);
        results = RULES.map(rule => evaluate(points, vectors, rule));
        cache.set(original, results);
    }
    return {mode: 'beta', model: MODEL, asOf, source: history.source, results: results.map(r => gate(r, fresh))};
}
module.exports = {betaForecast, gate};
