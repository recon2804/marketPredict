export function monthStart(end, period) {
    const months = {'1M': 1, '3M': 3, '6M': 6, '1Y': 12}[period];
    if (!months) return null;
    const d = new Date(end);
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - months);
    const month = d.getUTCMonth();
    d.setUTCDate(day);
    if (d.getUTCMonth() !== month) d.setUTCDate(0);
    return d.toISOString().slice(0, 10);
}
