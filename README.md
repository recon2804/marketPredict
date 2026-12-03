# MarketPredict

Lokální aplikace pro vlastní analýzu akcií a ETF. Původní frontend běží ze stejného Express serveru jako API. K burze ani k brokerovi se aplikace nepřipojuje a neprovádí obchody.

## Spuštění

1. Nainstaluj Node.js 22+ a spusť lokální MongoDB. Výchozí databáze je `marketpredict`; případně nastav vlastní `MONGODB_URI`.
2. V adresáři `backend` zkopíruj `.env.example` do `.env` (PowerShell: `Copy-Item .env.example .env`; bash: `cp .env.example .env`).
3. Do `.env` nastav vlastní klíč `ALPHA_VANTAGE_API_KEY`. Pro ověření skutečné historie IBM lze použít veřejný klíč `demo`; pro ostatní instrumenty je potřeba vlastní klíč. Žádné tajné údaje nedávej do frontendu ani do Gitu.
4. V adresáři `backend` spusť `npm ci` a `npm start`. Otevři **http://127.0.0.1:3000**. Ve výchozím stavu server naslouchá jen na lokální adrese.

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

## Verze 1.1: VWCE a fyzické zlato

- **VWCE:** Vanguard FTSE All-World UCITS ETF (Acc), ISIN `IE00BK5BQT80`, kotace **Xetra v EUR**. [Vanguard](https://www.vanguard.co.uk/professional/product/etf/equity/9679/IE00BK5BQT80) uvádí USD jako základní měnu fondu, ne jako měnu této kotace. Aplikace čte denní závěry ze [stránky historie Yahoo Finance](https://finance.yahoo.com/quote/VWCE.DE/history/) (přibližně rok); pro „Vše“ načítá dostupnou delší řadu a zobrazuje její skutečnou frekvenci. Dnešní cenu zahrnuje nejdřív v 18:00 středoevropského místního času. Nepotřebuje klíč Alpha Vantage.
- **PAMP Lady Fortuna 10 g:** sekce Zlato čte veřejný [výkupní ceník IBIS InGold](https://ibisingold.com/informace/vykup?currency=CZK&weight=10). Zobrazuje cenu kovu a celkovou ceníkovou výkupní cenu s případnými prémiemi, v CZK za celý slitek a za gram (děleno 10), včetně času ceníku. Prémie se uplatňují podle podmínek prodejce. Nejde o prodejní cenu e-shopu ani o závaznou výkupní nabídku.
- Oba nové zdroje používají vyrovnávací paměť. Při chybě zobrazí poslední dostupnou hodnotu s upozorněním, pokud ji mají. Jinak oznámí nedostupnost. Transakční portfolio nadále vede jen instrumenty v USD; EUR a CZK se s USD nesčítají.


## Verze 1.2: iPhone přes domácí Wi-Fi

1. Připoj počítač a iPhone ke stejné důvěryhodné domácí Wi-Fi (ne k síti pro hosty). Na Windows spusť `ipconfig` a u adaptéru Wi-Fi si opiš **Adresu IPv4**. Na iPhonu otevři **Nastavení → Wi-Fi → ⓘ u připojené sítě → IP adresa** v části IPv4. Jde o místní adresy, ne o veřejnou IP.
2. V souboru `backend/.env` doplň **svoje** hodnoty. Níže jsou příklady:

   ```dotenv
   MARKETPREDICT_LAN_HOST=192.168.1.20
   MARKETPREDICT_LAN_CLIENT=192.168.1.45
   MARKETPREDICT_LAN_PORTFOLIO=0
   ```

3. Pokud přístup blokuje brána Windows, nastav domácí Wi-Fi jako **Soukromou** a v PowerShellu spuštěném jako správce povol jen konkrétní počítačovou adresu, port a IP telefonu. Příklady nahraď svými adresami; pokud v `.env` používáš jiný `PORT`, změň i port pravidla:

   ```powershell
   New-NetFirewallRule -DisplayName "MarketPredict - iPhone doma" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000 -LocalAddress 192.168.1.20 -RemoteAddress 192.168.1.45 -Profile Private
   ```

   Nepovoluj Node.js plošně na veřejných sítích a nepřesměrovávej port na routeru. [Dokumentace brány Windows](https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule?view=windowsdefender)
4. V adresáři `backend` spusť nebo restartuj `npm start`. Do Safari na iPhonu zadej adresu z řádku **MarketPredict (domácí Wi-Fi)**, např. `http://192.168.1.20:3000`. Počítač musí zůstat vzhůru a aplikace spuštěná. Na počítači dál funguje `http://127.0.0.1:3000`.

Na iPhonu jsou dostupné trhy, grafy, predikce a zlato. **Portfolio zůstává standardně jen na počítači**, protože domácí přístup běží přes nešifrované HTTP. Pokud ho potřebuješ na povoleném iPhonu a důvěřuješ své domácí síti, nastav `MARKETPREDICT_LAN_PORTFOLIO=1` a restartuj server. Omezení podle IP není přihlášení ani náhrada za HTTPS. Režim nezapínej na veřejné Wi-Fi a nepropojuj ho s veřejným tunelem.

Pokud router změní IP počítače nebo iPhonu, uprav `.env` i pravidlo brány a znovu spusť aplikaci. Trvalejší řešení je rezervace IP adres pro obě zařízení v DHCP nastavení vlastního routeru. Domácí režim vypneš smazáním obou IP z `.env` a nastavením `MARKETPREDICT_LAN_PORTFOLIO=0`.

## Verze 1.3 Beta: AI predikce směru

V části **AI predikce** zvol instrument na dashboardu. Výpočet běží lokálně v Node.js, bez externího AI API a bez přístupu k portfoliu. Pro každou akcii a ETF odhaduje možnost, že závěrečná cena bude po **1 nebo 5 obchodních seancích** výš než poslední známá závěrečná cena. Remízu řadí mezi „bez růstu“. Maloobchodní ceník fyzického zlata do modelu nevstupuje.

- Model je regulovaná logistická regrese nad pohyby závěrečných cen, volatilitou a vzdáleností od SMA20. Bere nejvýše 755 posledních denních závěrů. Týdenní graf není vstupem do predikce.
- Historická kontrola postupuje časem. Při každém odhadu se počítá pouze s předchozími obdobími, jejichž celý horizont už v tom okamžiku uplynul. Testovací období se u pětidenních odhadů nepřekrývají. Srovnávací model používá dosavadní četnost růstových období. Zobrazené metriky jsou trefnost směru a Brierova chyba pravděpodobnosti (nižší je lepší), nikoli výnos.
- Signál **Nákup** je možný při odhadu růstu alespoň 60 %, **Prodej** při nejvýše 40 %. V obou případech musí být data aktuální, nejméně 20 dokončených historických odhadů, v tréninku dost příkladů obou směrů a Brierova chyba modelu alespoň o 0,01 nižší než srovnání, bez horší trefnosti směru. Jinak model zobrazí **Vyčkat**.
- Na pětidenní predikci je potřeba alespoň 190 denních závěrů. Bezplatných až 100 závěrů Alpha Vantage nestačí; pro VWCE se používá zhruba rok denní historie a pro ostatní lze při odpovídajícím tarifu použít plnou denní historii. Při chybě zdroje nebo datech starších než pět kalendářních dní se provozní signál nevydá.
- Odhad nezohledňuje zprávy, poplatky, spread, daně, vhodnost nákupu pro konkrétního člověka ani změnu tržního režimu. Při splitu mohou výsledek zkreslit neupravené ceny. Historický test nedokládá budoucí zisk. Aplikace se nepřipojuje k brokerovi a nemůže zadat obchod. [Rizika AI nástrojů při investování](https://www.investor.gov/introduction-investing/general-resources/news-alerts/alerts-bulletins/investor-alerts/artificial-intelligence-fraud)
