const instruments = [
    {symbol: 'AAPL', name: 'Apple', type: 'stock'},
    {symbol: 'MSFT', name: 'Microsoft', type: 'stock'},
    {symbol: 'IBM', name: 'IBM', type: 'stock'},
    {symbol: 'NVDA', name: 'NVIDIA', type: 'stock'},
    {symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', type: 'etf'},
    {symbol: 'QQQ', name: 'Invesco QQQ Trust', type: 'etf'},
    {symbol: 'VT', name: 'Vanguard Total World Stock ETF', type: 'etf'}
].map(instrument => ({...instrument, currency: 'USD'}));
module.exports = {instruments, catalog: new Map(instruments.map(i => [i.symbol, i]))};
