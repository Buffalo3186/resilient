# @resilient-labs/rpc

Транспорт для внешних API, который переживает сбои. Берёт на себя то, что
в каждом проекте пишут заново и обычно плохо: таймауты, повторы, лимиты,
резервные узлы и внятные ошибки.

**Не про крипту.** Пакет про HTTP: подойдёт любому сервису, который дёргает
чужие API — платежи, логистика, маркетплейсы, карты, погода.

```bash
npm install @resilient-labs/rpc
```

## За 5 минут

```ts
import { ResilientClient, TransportError } from "@resilient-labs/rpc";

const api = new ResilientClient({ timeout: 10_000 });

try {
  const order = await api.json<{ id: string; total: number }>(
    "https://api.shop.example.com/orders/42",
  );
  console.log(order.total);
} catch (error) {
  if (TransportError.is(error)) {
    // error.kind — машиночитаемая причина, error.hint — что сказать пользователю
    console.error(error.kind, error.hint);
  }
}
```

Повторы, ограничение частоты и разбор сбоев уже внутри. Ничего настраивать
не обязательно.

## JSON-RPC с резервными узлами

Если у сервиса несколько адресов — запрос сам уйдёт на живой:

```ts
import { JsonRpcClient, TransportError } from "@resilient-labs/rpc";

const rpc = new JsonRpcClient({
  endpoints: [
    "https://node-a.example.com",
    "https://node-b.example.com",
  ],
});

const blockNumber = await rpc.call<string>("eth_blockNumber");

// Пакетный режим: несколько методов одним HTTP-запросом
const results = await rpc.batch([
  { method: "eth_getBalance", params: ["0xabc…", "latest"] },
  { method: "eth_gasPrice" },
]);
```

## Что решает

### 1. Проблема: зависший запрос останавливает приложение

`AbortController` не всегда спасает: при обрыве через прокси промис `fetch`
может не отклониться вообще. Приложение замирает, и пользователь видит
вечную загрузку.

**Решение:** таймаут сделан гонкой с таймером, а не только через отмену.
Управление возвращается в любом случае.

```ts
const api = new ResilientClient({ timeout: 8_000 });
// Через 8 секунд управление гарантированно вернётся
```

### 2. Проблема: 429 от чужого API

Публичные API считают частоту и параллелизм. Наивный код получает 429,
повторяет сразу же, получает снова и окончательно упирается в лимит.

**Решение:** ограничитель параллелизма, пауза между запросами к одному хосту
и остывание после 429 — с учётом заголовка `Retry-After`.

```ts
const api = new ResilientClient({
  maxConcurrent: 3,        // не больше трёх запросов одновременно
  hostIntervalMs: 130,     // пауза между запросами к одному хосту
  rateLimitPauseMs: 2200,  // остывание после 429
});
```

### 3. Проблема: `catch (e)` и непонятно, что случилось

Код пытается различить `TypeError`, `AbortError`, `SyntaxError` и HTTP-статус
в одном блоке `catch`, и всё равно показывает пользователю «Произошла ошибка».

**Решение:** одна ошибка с полем `kind` и готовой подсказкой.

```ts
try {
  await api.json(url);
} catch (error) {
  if (TransportError.is(error)) {
    switch (error.kind) {
      case "offline":    return showBanner("Нет интернета");
      case "timeout":    return retryLater();
      case "rate_limit": return retryLater(error.retryAfterMs);
      case "http":       return showServerError(error.status);
      case "network":    return showOffline();
      case "decode":     return reportBug(error);
    }
  }
}
```

| `kind` | Когда возникает | Повторяем |
|---|---|---|
| `offline` | браузер сообщает, что сети нет | нет |
| `network` | соединение не установилось: DNS, обрыв, CORS | да |
| `timeout` | запрос не уложился в отведённое время | да |
| `rate_limit` | ответ 429 | да, с паузой |
| `http` | ответ 4xx/5xx | 5xx — да |
| `rpc` | корректный HTTP, ошибка в теле | нет |
| `decode` | ответ не разобрался | нет |
| `blocked` | страница открыта через `file://` | нет |
| `aborted` | запрос отменён вызывающим | нет |
| `circuit_open` | узел временно отключён | нет |

Поле `hint` уже содержит текст для пользователя, а `retryable` — решение,
повторять ли запрос.

### 4. Проблема: один из трёх запросов упал, и весь экран пустой

Классика: `Promise.all` роняет результат целиком из-за одного сбоя.

**Решение:** `settle` возвращает и успешные данные, и ошибки по отдельности.

```ts
const { values, errors } = await api.settle({
  profile: () => api.json("/api/profile"),
  orders:  () => api.json("/api/orders"),
  balance: () => api.json("/api/balance"),
});

// Показываем то, что загрузилось, и отдельно отмечаем то, что нет
render(values.profile, values.orders);
if (errors.balance) showRetryHint(errors.balance.kind);
```

### 5. Проблема: мёртвый узел съедает время на каждом запросе

Резервный адрес есть, но приложение всё равно сначала ждёт таймаут
основного — 15 секунд на каждый вызов.

**Решение:** автоматический выключатель. После серии сбоев узел помечается
отключённым, и запросы идут сразу на резервный.

```ts
const api = new ResilientClient({
  failuresBeforeOpen: 5,  // после пяти сбоев подряд
  openMs: 30_000,         // узел отдыхает 30 секунд
});

api.breakerState(); // { "https://node-a…": { failures: 5, openMs: 28400 } }
```

## Ожидание результата

Опрос с таймаутом — то, что обычно пишут руками и забывают ограничить:

```ts
import { poll } from "@resilient-labs/rpc";

const paid = await poll(
  async () => {
    const order = await api.json<{ status: string }>(`/api/orders/${id}`);
    return order.status === "paid" ? order : null;
  },
  { timeoutMs: 60_000, intervalMs: 2_000, signal: controller.signal },
);

if (!paid) showTimeout();
```

## Настройки

```ts
new ResilientClient({
  // Транспорт
  fetch: customFetch,        // своя реализация fetch
  timeout: 15_000,           // таймаут запроса
  retries: 2,                // повторов после первой попытки
  headers: { "x-api-key": "…" },

  // Ограничитель
  maxConcurrent: 3,
  hostIntervalMs: 130,
  rateLimitPauseMs: 2200,

  // Выключатель
  failuresBeforeOpen: 5,
  openMs: 30_000,

  // Своя логика
  retryDelay: (attempt, error) => 1000 * 2 ** attempt,
  shouldRetry: (error) => TransportError.is(error) && error.retryable,
});
```

## Диагностика

```ts
api.stats();
// {
//   active: 1, queued: 0, throttled: 14,
//   requests: 120, succeeded: 118, failed: 2,
//   breakerTrips: 1,
//   hosts: { "api.example.com": 1734… }
// }
```

## Отмена запросов

```ts
const controller = new AbortController();
button.onclick = () => controller.abort();

try {
  await api.json("/api/slow", { signal: controller.signal });
} catch (error) {
  if (TransportError.is(error) && error.kind === "aborted") {
    // пользователь сам отменил — это не сбой, в статистику не попадает
  }
}
```

## Требования

- Node 18+ или любой современный браузер (нужен глобальный `fetch`)
- Ноль зависимостей
- ESM и CommonJS, типы TypeScript в комплекте

## Проверка

```bash
npm test        # 46 тестов: таймауты, повторы, 429, лимиты, выключатель
```

Тесты используют подставной `fetch`, поэтому не требуют сети и не флакают.

## Лицензия

MIT
