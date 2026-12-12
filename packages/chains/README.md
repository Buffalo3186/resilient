# @resilient-labs/chains

Адаптеры блокчейнов с единым интерфейсом. Читает балансы, историю и комиссии
из EVM-сетей, Solana и TRON — одинаковым кодом.

Особенности каждой сети спрятаны внутри: наружу выходят `Portfolio`,
`HistoryItem` и `FeeEstimate`. Не нужно помнить, что у TRON адрес в base58
с байтом `0x41`, а у Solana комиссия считается в лампортах.

```bash
npm install @resilient-labs/chains
```

## За 5 минут

```ts
import { ChainClient, TESTNETS } from "@resilient-labs/chains";

const client = new ChainClient();

// Один адрес на сеть — можно свои
const addresses = {
  sepolia: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  solana: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  tron: "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL",
};

const { portfolios, errors } = await client.portfolios(TESTNETS, addresses);

for (const portfolio of portfolios) {
  console.log(portfolio.chain.name);
  for (const asset of portfolio.assets) {
    console.log(`  ${asset.symbol}: ${asset.formatted}`);
  }
}
```

Вывод — реальные данные из тестовых сетей:

```
Sepolia
  ETH: 63.58617952737018547
  USDC: 9460.612963
  LINK: 67.111000000000101
  WETH: 0.1371412439380201
Solana Devnet
  SOL: 5.93807054
TRON Nile
  TRX: 2853.188538
  USDT: 100015.03
```

## Что внутри

### Балансы

```ts
const portfolio = await client.portfolio(TESTNETS[0], address);

portfolio.assets;      // нативный актив и токены
portfolio.fee;         // оценка комиссии сети
portfolio.failures;    // что именно не загрузилось и почему
```

Портфель собирается **одним HTTP-запросом**. Публичные узлы считают лимит
по запросам, а не по методам: шесть отдельных вызовов подряд почти
гарантированно дают 429, а один пакетный проходит стабильно.

Если один токен не ответил, остальные всё равно загрузятся — причина
попадёт в `failures`.

### История операций

```ts
const items = await client.history(TESTNETS[0], address, 15);

for (const item of items) {
  console.log(item.direction);  // "in" | "out"
  console.log(item.formatted);  // "0.5"
  console.log(item.symbol);     // "ETH"
  console.log(item.status);     // "confirmed" | "pending" | "failed"
  console.log(item.feeFormatted);
  console.log(item.explorer);   // ссылка на обозреватель
}
```

У каждой сети свой способ получения истории, и это спрятано:

| Сеть | Источник | Особенность |
|---|---|---|
| EVM | Blockscout API | отдельный HTTP-сервис, не JSON-RPC |
| Solana | `getSignaturesForAddress` + `getTransaction` | детали тянутся последовательно, иначе 429 |
| TRON | `/v1/accounts/{addr}/transactions` | **только GET**: тот же путь через POST отдаёт 405 |

Для Solana сумма перевода вычисляется как разница балансов **за вычетом
комиссии** — иначе списание показывается больше реального перевода.

### Проверка адресов

```ts
import { validateAddress } from "@resilient-labs/chains";

validateAddress("evm", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
// { ok: true }

validateAddress("evm", "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96046");
// { ok: false, reason: "Неверная контрольная сумма адреса (EIP-55). Возможно, правильный вариант: 0xd8da…" }

validateAddress("solana", "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045");
// { ok: false, reason: "Адрес Solana должен быть в формате base58" }

validateAddress("tron", "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeM");
// { ok: false, reason: "Контрольная сумма адреса TRON не совпадает — проверьте адрес" }
```

Проверка настоящая, а не регулярка:

- **EVM** — для адресов в смешанном регистре считается контрольная сумма
  **EIP-55**. Опечатка в регистре будет поймана, и в подсказке придёт
  правильный вариант.
- **Solana** — base58, ровно **32 байта**. EVM-адрес не пройдёт: в алфавите
  base58 нет символа `0`.
- **TRON** — base58, 25 байт, первый байт `0x41`, двойной **SHA-256**
  контрольной суммы.

Keccak-256 и SHA-256 реализованы внутри — пакет не тянет зависимостей.
Обе реализации сверены с эталонами в тестах.

### Суммы без потери точности

Балансы в wei не помещаются в `double`: `Number("9007199254740993")`
вернёт `9007199254740992`, и кошелёк покажет неверный баланс.

```ts
import { formatUnits, parseUnits, compareUnits } from "@resilient-labs/chains";

formatUnits("63586179527370185470", 18);
// "63.58617952737018547" — точность сохранена

parseUnits("0.05", 18);
// 50000000000000000n

parseUnits("1,5", 6);  // запятая тоже понимается
// 1500000n

// Проверка перед отправкой: хватает ли средств с учётом комиссии
compareUnits(balance, addUnits(amount, fee)) >= 0;
```

## Свои сети

`TESTNETS` — просто описание. Можно собрать своё:

```ts
import { ChainClient } from "@resilient-labs/chains";

const myChain = {
  id: "mainnet",
  name: "Ethereum",
  kind: "evm" as const,
  short: "ETH",
  symbol: "ETH",
  decimals: 18,
  color: "#627eea",
  badge: "mainnet",
  chainId: 1,
  rpc: ["https://eth-mainnet.g.alchemy.com/v2/…"],  // свой узел
  explorer: "https://etherscan.io",
  tokens: [
    {
      symbol: "USDC",
      name: "USD Coin",
      address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      decimals: 6,
      stable: true,
    },
  ],
};

const client = new ChainClient();
const portfolio = await client.portfolio(myChain, address);
```

Для продакшна обязателен свой узел: публичные RPC лимитируют запросы
и не дают гарантий доступности.

## Обработка ошибок

Пакет использует `TransportError` из `@resilient-labs/rpc`:

```ts
import { TransportError } from "@resilient-labs/rpc";

try {
  const portfolio = await client.portfolio(chain, address);
} catch (error) {
  if (TransportError.is(error)) {
    switch (error.kind) {
      case "network":  showOffline(); break;
      case "timeout":  offerRetry(); break;
      case "rate_limit": waitAndRetry(error.retryAfterMs); break;
      case "rpc":      showChainRejected(error.details); break;
    }
  }
}
```

Отдельно стоит `failures` — частичные сбои внутри успешного запроса:

```ts
if (portfolio.failures.length) {
  // Активы загрузились, но часть токенов — нет
  console.warn(portfolio.failures.map((f) => f.what));
}
```

## Требования

- Node 18+ или современный браузер
- Зависимость: `@resilient-labs/rpc`
- ESM и CommonJS, типы TypeScript в комплекте

## Проверка

```bash
npm test    # 79 тестов: адреса, EIP-55, keccak, sha256, точность сумм, адаптеры
```

Отдельно есть проверка на живых тестнетах — она подтверждает, что адаптеры
действительно читают блокчейн:

```bash
node scripts/verify-live.mjs
```

## Лицензия

MIT
