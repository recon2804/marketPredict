function analyze(points) {
    if (!points.length) return null;
    const values = points.map(p => p.value);
    const average = (end, days) => values.slice(end + 1 - days, end + 1).reduce((a, b) => a + b, 0) / days;
    const sma = n => points.flatMap((p, i) => i + 1 < n ? [] : [{time: p.time, value: average(i, n)}]);
    const rsi = [];
    let gain = 0, loss = 0;
    for (let i = 1; i < values.length; i++) {
        const delta = values[i] - values[i - 1], up = Math.max(delta, 0), down = Math.max(-delta, 0);
        if (i <= 14) {
            gain += up / 14;
            loss += down / 14;
        } else {
            gain = (13 * gain + up) / 14;
            loss = (13 * loss + down) / 14;
        }
        if (i >= 14) rsi.push({time: points[i].time, value: loss ? 100 - 100 / (1 + gain / loss) : gain ? 100 : 50});
    }
    // Each prediction uses only closes through session i. The target is i+1.
    // Baseline uses only observed directions through session i.
    const evaluation = [];
    const start = Math.max(19, Math.floor(points.length * 0.6));
    let upCount = 0;
    for (let i = 1; i < values.length; i++) {
        upCount += Number(values[i] > values[i - 1]);
        if (i < start || i >= values.length - 1) continue;
        evaluation.push({
            actual: Number(values[i + 1] > values[i]),
            prediction: Number(values[i] > average(i, 20)),
            baseline: Number(upCount >= i / 2)
        });
    }
    const rate = key => evaluation.reduce((count, row) => count + Number(row[key] === row.actual), 0) / evaluation.length;
    return {
        sma20: sma(20), sma50: sma(50), rsi,
        experiment: evaluation.length >= 20 ? {
            observations: evaluation.length, first: points[start + 1].time, last: points.at(-1).time,
            directionAccuracy: rate('prediction'), baselineAccuracy: rate('baseline'),
            nextDirection: values.at(-1) > average(values.length - 1, 20) ? 'up' : 'not-up'
        } : null
    };
}
module.exports = {analyze};
