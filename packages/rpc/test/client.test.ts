import { test } from "node:test";
import assert from "node:assert/strict";

import { ResilientClient } from "../src/client.ts";
import { TransportError } from "../src/errors.ts";
import type { ResilientClientOptions } from "../src/types.ts";

/**
 * Тесты транспорта. Вместо реальной сети — подставной fetch, который
 * отдаёт заранее заданные ответы и сбои. Так проверяются именно те случаи,
 * ради которых библиотека написана: 429, таймаут, обрыв, мусор в ответе.
 */

/** Ответ-заглушка. */
function response(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: init.headers ?? {},
  });
}

/** Считающий вызовы подставной fetch. */
function stubFetch(handler: (url: string, init: RequestInit, call: number) => Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {}, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}

/** Клиент без задержек: тесты не должны ждать реальные паузы. */
function fastClient(options: ResilientClientOptions = {}): ResilientClient {
  return new ResilientClient({
    retryDelay: () => 0,
    maxConcurrent: 10,
    hostIntervalMs: 0,
    rateLimitPauseMs: 1,
    ...options,
  });
}

/* ─────────────────────────── Успешный путь ─────────────────────────── */

test("json: успешный ответ разбирается", async () => {
  const { impl } = stubFetch(async () => response('{"ok":true}'));
  const client = fastClient({ fetch: impl });

  const data = await client.json<{ ok: boolean }>("https://api.test/health");

  assert.deepEqual(data, { ok: true });
  assert.equal(client.stats().succeeded, 1);
  assert.equal(client.stats().failed, 0);
});

test("postJson: тело уходит как JSON с правильным заголовком", async () => {
  let seenBody = "";
  let seenType = "";
  const { impl } = stubFetch(async (_url, init) => {
    seenBody = String(init.body);
    seenType = String((init.headers as Record<string, string>)["content-type"]);
    return response('{"id":7}');
  });
  const client = fastClient({ fetch: impl });

  const data = await client.postJson<{ id: number }>("https://api.test/items", { name: "test" });

  assert.equal(data.id, 7);
  assert.equal(seenBody, '{"name":"test"}');
  assert.match(seenType, /application\/json/);
});

/* ─────────────────────────── Повторы ─────────────────────────── */

test("429 повторяется и в итоге проходит", async () => {
  const { impl, calls } = stubFetch(async (_url, _init, call) => {
    if (call === 1) return response("slow down", { status: 429 });
    return response('{"ok":true}');
  });
  const client = fastClient({ fetch: impl, retries: 2 });

  const data = await client.json<{ ok: boolean }>("https://api.test/data");

  assert.deepEqual(data, { ok: true });
  assert.equal(calls.length, 2, "должно быть две попытки: 429 и успех");
});

test("Retry-After учитывается при повторе", async () => {
  let delayMs = -1;
  const { impl } = stubFetch(async (_url, _init, call) => {
    if (call === 1) return response("", { status: 429, headers: { "retry-after": "3" } });
    return response("{}");
  });
  const client = new ResilientClient({
    fetch: impl,
    retries: 1,
    maxConcurrent: 10,
    hostIntervalMs: 0,
    retryDelay: (_attempt, error) => {
      delayMs = TransportError.is(error) ? (error.retryAfterMs ?? -1) : -1;
      return 0;
    },
  });

  await client.json("https://api.test/data");

  assert.equal(delayMs, 3000, "заголовок Retry-After должен превратиться в 3 секунды");
});

test("5xx повторяется и сдаётся после лимита попыток", async () => {
  const { impl, calls } = stubFetch(async () => response("boom", { status: 503 }));
  const client = fastClient({ fetch: impl, retries: 2 });

  await assert.rejects(
    () => client.json("https://api.test/data"),
    (error: unknown) => {
      assert.ok(TransportError.is(error));
      assert.equal(error.kind, "http");
      assert.equal(error.status, 503);
      assert.equal(error.retryable, true);
      return true;
    },
  );
  assert.equal(calls.length, 3, "первая попытка плюс два повтора");
});

test("4xx не повторяется: повтор бессмысленен", async () => {
  const { impl, calls } = stubFetch(async () => response("nope", { status: 400 }));
  const client = fastClient({ fetch: impl, retries: 3 });

  await assert.rejects(() => client.json("https://api.test/data"));
  assert.equal(calls.length, 1, "400 не повторяем");
});

test("сетевой обрыв повторяется, затем проходит", async () => {
  const { impl, calls } = stubFetch(async (_url, _init, call) => {
    if (call < 3) throw new TypeError("Failed to fetch");
    return response('{"ok":1}');
  });
  const client = fastClient({ fetch: impl, retries: 3 });

  const data = await client.json<{ ok: number }>("https://api.test/data");

  assert.deepEqual(data, { ok: 1 });
  assert.equal(calls.length, 3);
});

test("обрыв связи даёт вид network, а не http", async () => {
  // Сетевой сбой — это не HTTP-статус, и подсказка не должна говорить
  // «сервер вернул ошибку ?». Различаем явно.
  const { impl } = stubFetch(async () => {
    throw new TypeError("Failed to fetch");
  });
  const client = fastClient({ fetch: impl, retries: 0 });

  await assert.rejects(
    () => client.json("https://api.test/data"),
    (error: unknown) => {
      assert.ok(TransportError.is(error));
      assert.equal(error.kind, "network");
      assert.equal(error.retryable, true);
      assert.match(error.hint, /соединиться|недоступен|CORS/i);
      assert.doesNotMatch(error.hint, /\?/, "в подсказке не должно быть заглушки вместо статуса");
      return true;
    },
  );
});

/* ─────────────────────────── Таймаут ─────────────────────────── */

test("таймаут срабатывает, даже если fetch игнорирует abort", async () => {
  // Ключевой случай: промис не отклоняется и не завершается никогда.
  // Так ведут себя некоторые браузеры и прокси при обрыве соединения.
  const neverResolves = (() => new Promise<Response>(() => {})) as typeof fetch;
  const client = fastClient({ fetch: neverResolves, timeout: 40, retries: 0 });

  const started = Date.now();
  await assert.rejects(
    () => client.json("https://api.test/hang"),
    (error: unknown) => {
      assert.ok(TransportError.is(error));
      assert.equal(error.kind, "timeout");
      assert.equal(error.retryable, true);
      return true;
    },
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, `должно вернуться быстро, а ждали ${elapsed} мс`);
});

test("AbortError от fetch превращается в timeout", async () => {
  const aborting = (async () => {
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  }) as unknown as typeof fetch;
  const client = fastClient({ fetch: aborting, retries: 0 });

  await assert.rejects(
    () => client.json("https://api.test/data"),
    (error: unknown) => TransportError.is(error) && error.kind === "timeout",
  );
});

/* ─────────────────────────── Отмена ─────────────────────────── */

test("внешний AbortSignal отменяет запрос и не считается сбоем", async () => {
  const slow = ((_url: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(response("{}")), 5000);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    })) as typeof fetch;

  const client = fastClient({ fetch: slow, retries: 3 });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 30);

  await assert.rejects(
    () => client.json("https://api.test/slow", { signal: controller.signal }),
    (error: unknown) => TransportError.is(error) && error.kind === "aborted",
  );

  const stats = client.stats();
  assert.equal(stats.failed, 0, "отмена — не сбой сервиса");
  assert.equal(stats.requests, 0, "отменённый запрос не идёт в статистику");
});

/* ─────────────────────────── Разбор ответа ─────────────────────────── */

test("не-JSON ответ даёт decode", async () => {
  const { impl } = stubFetch(async () => response("<html>502 Bad Gateway</html>", { status: 200 }));
  const client = fastClient({ fetch: impl, retries: 0 });

  await assert.rejects(
    () => client.json("https://api.test/html"),
    (error: unknown) => {
      assert.ok(TransportError.is(error));
      assert.equal(error.kind, "decode");
      assert.equal(error.retryable, false, "повтор не поможет");
      return true;
    },
  );
});

/* ─────────────────────────── Частичный сбой ─────────────────────────── */

test("settle: одна упавшая задача не рушит остальные", async () => {
  const { impl } = stubFetch(async (url) => {
    if (url.includes("broken")) throw new TypeError("Failed to fetch");
    return response('{"value":42}');
  });
  const client = fastClient({ fetch: impl, retries: 0 });

  const result = await client.settle({
    good: () => client.json<{ value: number }>("https://api.test/good"),
    broken: () => client.json("https://api.test/broken"),
  });

  assert.deepEqual(result.values.good, { value: 42 });
  assert.equal(result.errors.broken?.kind, "network");
  assert.equal(result.values.broken, undefined);
});

/* ─────────────────────────── Ограничитель ─────────────────────────── */

test("ограничитель не пускает больше запросов, чем разрешено", async () => {
  let peak = 0;
  let current = 0;
  const { impl } = stubFetch(async () => {
    current += 1;
    peak = Math.max(peak, current);
    await new Promise((resolve) => setTimeout(resolve, 20));
    current -= 1;
    return response("{}");
  });
  const client = new ResilientClient({
    fetch: impl,
    maxConcurrent: 2,
    hostIntervalMs: 0,
    retryDelay: () => 0,
  });

  await Promise.all(
    Array.from({ length: 8 }, (_, index) => client.json(`https://api.test/item-${index}`)),
  );

  assert.ok(peak <= 2, `одновременных запросов было ${peak}, а лимит 2`);
  assert.ok(client.stats().throttled > 0, "часть запросов должна была встать в очередь");
});

test("запросы к одному хосту разнесены по времени", async () => {
  const stamps: number[] = [];
  const { impl } = stubFetch(async () => {
    stamps.push(Date.now());
    return response("{}");
  });
  const client = new ResilientClient({
    fetch: impl,
    hostIntervalMs: 40,
    maxConcurrent: 1,
    retryDelay: () => 0,
  });

  await Promise.all([
    client.json("https://api.test/a"),
    client.json("https://api.test/b"),
    client.json("https://api.test/c"),
  ]);

  assert.equal(stamps.length, 3);
  for (let i = 1; i < stamps.length; i++) {
    const gap = stamps[i]! - stamps[i - 1]!;
    assert.ok(gap >= 30, `интервал между запросами ${gap} мс, а нужен не меньше 40`);
  }
});

test("после 429 хост остывает и не получает запросы сразу", async () => {
  const { impl, calls } = stubFetch(async (_url, _init, call) => {
    if (call === 1) return response("", { status: 429 });
    return response("{}");
  });
  const client = new ResilientClient({
    fetch: impl,
    retries: 1,
    rateLimitPauseMs: 200,
    hostIntervalMs: 0,
    maxConcurrent: 10,
    retryDelay: () => 0,
  });

  const started = Date.now();
  await client.json("https://api.test/data");
  const elapsed = Date.now() - started;

  assert.equal(calls.length, 2);
  assert.ok(elapsed >= 150, `после 429 должна быть пауза, а прошло ${elapsed} мс`);
});

test("разные хосты не блокируют друг друга", async () => {
  const stamps = new Map<string, number>();
  const { impl } = stubFetch(async (url) => {
    stamps.set(new URL(url).host, Date.now());
    return response("{}");
  });
  const client = new ResilientClient({
    fetch: impl,
    hostIntervalMs: 500,
    maxConcurrent: 10,
    retryDelay: () => 0,
  });

  const started = Date.now();
  await Promise.all([
    client.json("https://alpha.test/a"),
    client.json("https://beta.test/b"),
  ]);

  const elapsed = Date.now() - started;
  assert.ok(elapsed < 400, `разные хосты должны идти параллельно, а заняло ${elapsed} мс`);
});

/* ─────────────────────────── Автоматический выключатель ─────────────────────────── */

test("мёртвый узел отключается после серии сбоев", async () => {
  const { impl, calls } = stubFetch(async () => {
    throw new TypeError("Failed to fetch");
  });
  const client = fastClient({
    fetch: impl,
    retries: 0,
    failuresBeforeOpen: 3,
    openMs: 5000,
  });

  for (let i = 0; i < 3; i++) {
    await assert.rejects(() => client.json("https://dead.test/x"));
  }

  const state = client.breakerState()["https://dead.test/x"];
  assert.ok(state, "состояние узла должно быть известно");
  assert.equal(state.failures, 3);
  assert.ok(state.openMs > 0, "узел должен быть отключён");

  const before = calls.length;
  await client.json("https://dead.test/y").catch(() => undefined);
  assert.ok(calls.length > before, "запрос всё равно уходит: выключатель только сообщает состояние");
});

test("успех сбрасывает счётчик сбоев узла", async () => {
  const { impl } = stubFetch(async (_url, _init, call) => {
    if (call === 1) throw new TypeError("Failed to fetch");
    return response("{}");
  });
  const client = fastClient({ fetch: impl, retries: 0, failuresBeforeOpen: 5 });

  await client.json("https://flaky.test/a").catch(() => undefined);
  await client.json("https://flaky.test/a");

  const state = client.breakerState()["https://flaky.test/a"];
  assert.equal(state, undefined, "после успеха узел считается здоровым");
});

/* ─────────────────────────── Ошибки ─────────────────────────── */

test("hint объясняет, что делать при каждом типе сбоя", () => {
  const cases: Array<[ConstructorParameters<typeof TransportError>[0], RegExp]> = [
    ["offline", /интернет/i],
    ["network", /соединиться|недоступен|CORS/i],
    ["timeout", /повтор|ответил/i],
    ["rate_limit", /запросов/i],
    ["http", /ошибку/i],
    ["rpc", /./],
    ["decode", /разобрать/i],
    ["blocked", /CORS|file/i],
    ["aborted", /отменён/i],
    ["circuit_open", /отключён/i],
  ];

  for (const [kind, pattern] of cases) {
    const error = new TransportError(kind, "сообщение");
    assert.match(error.hint, pattern, `подсказка для ${kind} должна быть осмысленной`);
  }
});

test("hint использует статус для 5xx", () => {
  const server = new TransportError("http", "boom", { status: 503 });
  const client = new TransportError("http", "boom", { status: 404 });
  assert.match(server.hint, /503/);
  assert.match(client.hint, /404/);
});

test("TransportError.from приводит любой объект к единому виду", () => {
  assert.equal(TransportError.from(new Error("текст")).message, "текст");
  assert.equal(TransportError.from("строка").message, "строка");
  assert.equal(TransportError.from(undefined).message, "Неизвестная ошибка");

  const already = new TransportError("timeout", "уже наша");
  assert.equal(TransportError.from(already), already, "наша ошибка не оборачивается повторно");
});

test("toString содержит тип, хост и текст", () => {
  const error = new TransportError("timeout", "не ответил", { endpoint: "https://node.example.com/rpc" });
  const text = error.toString();
  assert.match(text, /timeout/);
  assert.match(text, /node\.example\.com/);
  assert.match(text, /не ответил/);
});

/* ─────────────────────────── Статистика ─────────────────────────── */

test("stats считает успехи и сбои", async () => {
  const { impl } = stubFetch(async (url) => {
    if (url.includes("bad")) throw new TypeError("Failed to fetch");
    return response("{}");
  });
  const client = fastClient({ fetch: impl, retries: 0 });

  await client.json("https://api.test/ok");
  await client.json("https://api.test/bad").catch(() => undefined);

  const stats = client.stats();
  assert.equal(stats.requests, 2);
  assert.equal(stats.succeeded, 1);
  assert.equal(stats.failed, 1);
});

test("reset очищает состояние", async () => {
  const { impl } = stubFetch(async () => response("{}"));
  const client = fastClient({ fetch: impl });
  await client.json("https://api.test/a");
  assert.equal(client.stats().requests, 1);

  client.reset();
  assert.equal(client.stats().requests, 0);
  assert.deepEqual(client.stats().hosts, {});
});

/* ─────────────────────────── Настройка ─────────────────────────── */

test("без fetch клиент не создаётся с понятной ошибкой", () => {
  const originalFetch = globalThis.fetch;
  // @ts-expect-error — намеренно убираем fetch, чтобы проверить защиту
  delete globalThis.fetch;
  try {
    assert.throws(
      () => new ResilientClient(),
      (error: unknown) => TransportError.is(error) && /fetch/i.test(error.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("свои заголовки клиента объединяются с заголовками запроса", async () => {
  let seen: Record<string, string> = {};
  const { impl } = stubFetch(async (_url, init) => {
    seen = init.headers as Record<string, string>;
    return response("{}");
  });
  const client = fastClient({ fetch: impl, headers: { "x-api-key": "secret", "x-common": "yes" } });

  await client.json("https://api.test/data", { headers: { "x-request": "1" } });

  assert.equal(seen["x-api-key"], "secret");
  assert.equal(seen["x-common"], "yes");
  assert.equal(seen["x-request"], "1");
});
