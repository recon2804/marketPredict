# MarketPredict

Lokální aplikace pro vlastní analýzu akcií a ETF. Původní frontend běží ze stejného Express serveru jako API. K burze ani k brokerovi se aplikace nepřipojuje a neprovádí obchody.

## Spuštění

1. Nainstaluj Node.js 22+ a spusť lokální MongoDB. Výchozí databáze je `marketpredict`; případně nastav vlastní `MONGODB_URI`.
2. V adresáři `backend` zkopíruj `.env.example` do `.env` (PowerShell: `Copy-Item .env.example .env`; bash: `cp .env.example .env`).
3. Do `.env` nastav vlastní klíč `ALPHA_VANTAGE_API_KEY`. Pro ověření skutečné historie IBM lze použít veřejný klíč `demo`; pro ostatní instrumenty je potřeba vlastní klíč. Žádné tajné údaje nedávej do frontendu ani do Gitu.
4. V adresáři `backend` spusť `npm ci` a `npm start`. Otevři **http://127.0.0.1:3000**. Server naslouchá jen na lokální adrese.

Tržní přehled funguje i bez MongoDB, portfolio ale v tom případě není dostupné. Zápis transakcí funguje i bez tržního klíče, chybí pouze ocenění. Jde o osobní aplikaci bez přihlašování; nezpřístupňuj ji přes veřejný server nebo tunel.

## Co je ve verzi 1.0

- **Trhy:** katalog sedmi amerických instrumentů v USD, filtry akcií a ETF, vyhledávání a závěrečné ceny s datem seance. Instrumenty jsou definované v `backend/data/instruments.js`. Nejsou-li data dostupná, aplikace nedosazuje ukázkové ceny.
- **Historie:** intervaly 1M / 3M / 6M / 1R / vše se odpočítávají od poslední známé denní ceny. Bezplatný denní výstup má až 100 seancí. Když denní data na delší období nestačí, graf načte týdenní závěry a označí změnu frekvence. Pro dlouhou **denní** historii lze nastavit `ALPHA_VANTAGE_OUTPUTSIZE=full` s odpovídajícím tarifem.
- **Technická analýza:** SMA 20/50 a Wilderovo RSI 14 počítané výhradně z denních závěrů. SMA se kreslí v denním, nikoli týdenním grafu. Nejde o ceny upravené o dividendy nebo splity.
- **Portfolio:** zápis již provedených transakcí a poplatků v USD, pozice, vážená průměrná pořizovací cena, realizovaný a nerealizovaný výsledek. Souběžné zápisy nemohou prodat více kusů, než je k uvedenému datu k dispozici. Opakování stejného požadavku nevytvoří duplicitní záznam. Pokud má cenu jen část portfolia, součet je označený jako oceněná část. Tato verze nezpracovává dividendy, splity, daně, shorty ani měnové převody a není určená pro daňovou evidenci.
- **Experiment:** jednoduché pravidlo nad SMA20 určuje směr následující seance. Výsledek se porovnává s referencí, která používá dosavadní většinu směrů. Oba výpočty mají přístup pouze k cenám známým v době odhadu; historické skóre se zobrazuje až od 20 testovaných seancí. Je to experiment, ne odhad výnosu, cenový cíl ani investiční doporučení.

## Datový provider a kvóta

Používá se [Alpha Vantage](https://www.alphavantage.co/documentation/). Server sdílí 15minutovou cache a denní kvótu mezi kurzy i historií. Stav počítadla zůstává v `backend/storage/alpha-vantage-quota.json` i po restartu; počítá se v UTC. Spouštěj jen jednu instanci se stejným souborem, pro daný klíč ideálně vyhrazený pro MarketPredict. `ALPHA_VANTAGE_DAILY_LIMIT` uprav podle tarifu a neodstraňuj soubor před uplynutím dne. Při chybě počítadla server raději volání nedělá. Pokud poskytovatel odmítne obnovu a server má starší data v paměti, výslovně je označí.

## Testy

- `npm test` v adresáři `backend`: kvóta a cache, časové intervaly, indikátory, logika portfolia a vstupní HTTP rozhraní.
- Pro integrační test nastav `TEST_MONGODB_URI` na testovací instanci MongoDB a spusť `npm test`. Test vytvoří a po doběhu odstraní vlastní dočasnou databázi, nesahá na portfolio.
- Grafy používají [TradingView Lightweight Charts](https://www.tradingview.com/lightweight-charts/).
