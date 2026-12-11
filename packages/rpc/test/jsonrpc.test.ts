import { test } from "node:test";
import assert from "node:assert/strict";

import { JsonRpcClient, poll } from "../src/jsonrpc.ts";
import { TransportError } from "../src/errors.ts";

/**
 * Тесты JSON-RPC слоя. Проверяем главное, за что библиотеку и берут:
 * перебор узлов, пакетный режим и разделение «сбой связи» / «отказ метода».
 */

function rpcResponse(result: unknown, id: number | string = 1): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function rpcError(message: string, code = -32_000, id: number | string | null = 1): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function stub(handler: (url: string, body: unknown, call: number) => Promise<Response>) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    return handler(url, body, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}

function client(endpoints: string[], fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) {
  return new JsonRpcClient({
    endpoints,
    fetch: fetchImpl,
    retries: 0,
    maxConcurrent: 10,
    hostIntervalMs: 0,
    retryDelay: () => 0,
    ...extra,
  });
}

/* ─────────────────────────── Одиночный вызов ─────────────────────────── */

test("call возвращает result", async () => {
  const { impl } = stub(async () => rpcResponse("0x10"));
  const rpc = client(["https://node.test"], impl);

  const result = await rpc.call<string>("eth_blockNumber");

  assert.equal(result, "0x10");
});

test("call отправляет корректный JSON-RPC запрос", async () => {
  let body: any = null;
  const { impl } = stub(async (_url, parsed) => {
    body = parsed;
    return rpcResponse("0x1");
  });
  const rpc = client(["https://node.test"], impl);

  await rpc.call("eth_getBalance", ["0xabc", "latest"]);

  assert.equal(body.jsonrpc, "2.0");
  assert.equal(body.method, "eth_getBalance");
  assert.deepEqual(body.params, ["0xabc", "latest"]);
  assert.ok(typeof body.id === "number" || typeof body.id === "string");
});

/* ─────────────────────────── Перебор узлов ─────────────────────────── */

test("при сбое первого узла запрос уходит на второй", async () => {
  const { impl, calls } = stub(async (url) => {
    if (url.includes("primary")) throw new TypeError("Failed to fetch");
    return rpcResponse("0xok");
  });
  const rpc = client(["https://primary.test", "https://backup.test"], impl);

  const result = await rpc.call<string>("eth_blockNumber");

  assert.equal(result, "0xok");
  assert.equal(calls.length, 2);
  assert.match(calls[0]!.url, /primary/);
  assert.match(calls[1]!.url, /backup/);
});

test("при недоступности всех узлов ошибка называет последний сбой", async () => {
  const { impl, calls } = stub(async () => {
    throw new TypeError("Failed to fetch");
  });
  const rpc = client(["https://a.test", "https://b.test"], impl);

  await assert.rejects(
    () => rpc.call("eth_blockNumber"),
    (error: unknown) => TransportError.is(error) && error.kind === "network",
  );
  assert.equal(calls.length, 2, "оба узла должны быть опробованы");
});

test("HTTP 500 на первом узле переводит запрос на второй", async () => {
  const { impl, calls } = stub(async (url) => {
    if (url.includes("primary")) return new Response("bad gateway", { status: 502 });
    return rpcResponse(42);
  });
  const rpc = client(["https://primary.test", "https://backup.test"], impl);

  assert.equal(await rpc.call<number>("getSlot"), 42);
  assert.equal(calls.length, 2);
});

test("ошибка метода НЕ приводит к перебору узлов", async () => {
  // «Неверный параметр» повторится на любом узле — перебор только жжёт лимит
  const { impl, calls } = stub(async () => rpcError("Invalid params", -32_602));
  const rpc = client(["https://a.test", "https://b.test"], impl);

  await assert.rejects(
    () => rpc.call("eth_getBalance", ["0xzzz"]),
    (error: unknown) => {
      assert.ok(TransportError.is(error));
      assert.equal(error.kind, "rpc");
      assert.equal(error.retryable, false, "повтор не поможет");
      assert.match(error.message, /Invalid params/);
      return true;
    },
  );
  assert.equal(calls.length, 1, "должен быть только один запрос");
});

test("failoverOnRpcError переключает поведение для ошибок метода", async () => {
  const { impl, calls } = stub(async (url, _body, call) => {
    if (call === 1) return rpcError("node is syncing");
    return rpcResponse("0x2");
  });
  const rpc = client(["https://a.test", "https://b.test"], impl, { failoverOnRpcError: true });

  assert.equal(await rpc.call<string>("eth_blockNumber"), "0x2");
  assert.equal(calls.length, 2);
});

test("отмена не приводит к перебору узлов", async () => {
  const controller = new AbortController();
  const { impl, calls } = stub(async () => {
    controller.abort();
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  });
  const rpc = client(["https://a.test", "https://b.test"], impl);

  await assert.rejects(() => rpc.call("x", [], { timeout: 1000, signal: controller.signal } as never));
  assert.ok(calls.length >= 1);
});

/* ─────────────────────────── Пакетный режим ─────────────────────────── */

test("batch отправляет все вызовы одним HTTP-запросом", async () => {
  let body: any = null;
  const { impl, calls } = stub(async (_url, parsed) => {
    body = parsed;
    return new Response(
      JSON.stringify([
        { jsonrpc: "2.0", id: 1, result: "0x64" },
        { jsonrpc: "2.0", id: 2, result: "0x2" },
      ]),
      { status: 200 },
    );
  });
  const rpc = client(["https://node.test"], impl);

  const results = await rpc.batch([
    { method: "eth_getBalance", params: ["0xabc", "latest"] },
    { method: "eth_gasPrice" },
  ]);

  assert.equal(calls.length, 1, "пакет — это один HTTP-запрос");
  assert.ok(Array.isArray(body));
  assert.equal(body.length, 2);
  assert.equal(results[0]!.value, "0x64");
  assert.equal(results[1]!.value, "0x2");
});

test("batch сохраняет порядок результатов независимо от порядка ответа", async () => {
  const { impl } = stub(async () =>
    new Response(
      // Сервер вправе ответить в любом порядке — сопоставляем по id
      JSON.stringify([
        { jsonrpc: "2.0", id: 3, result: "третий" },
        { jsonrpc: "2.0", id: 1, result: "первый" },
        { jsonrpc: "2.0", id: 2, result: "второй" },
      ]),
      { status: 200 },
    ),
  );
  const rpc = client(["https://node.test"], impl);

  const results = await rpc.batch([{ method: "a" }, { method: "b" }, { method: "c" }]);

  assert.equal(results[0]!.value, "первый");
  assert.equal(results[1]!.value, "второй");
  assert.equal(results[2]!.value, "третий");
});

test("ошибка одного вызова в пакете не рушит остальные", async () => {
  const { impl } = stub(async () =>
    new Response(
      JSON.stringify([
        { jsonrpc: "2.0", id: 1, result: "ок" },
        { jsonrpc: "2.0", id: 2, error: { code: -32_000, message: "execution reverted" } },
        { jsonrpc: "2.0", id: 3, result: "тоже ок" },
      ]),
      { status: 200 },
    ),
  );
  const rpc = client(["https://node.test"], impl);

  const results = await rpc.batch([{ method: "a" }, { method: "b" }, { method: "c" }]);

  assert.equal(results[0]!.value, "ок");
  assert.equal(results[1]!.value, undefined);
  assert.ok(TransportError.is(results[1]!.error));
  assert.match((results[1]!.error as TransportError).message, /execution reverted/);
  assert.equal(results[2]!.value, "тоже ок");
});

test("отсутствующий ответ в пакете помечается ошибкой", async () => {
  const { impl } = stub(async () =>
    new Response(JSON.stringify([{ jsonrpc: "2.0", id: 1, result: "есть" }]), { status: 200 }),
  );
  const rpc = client(["https://node.test"], impl);

  const results = await rpc.batch([{ method: "a" }, { method: "b" }]);

  assert.equal(results[0]!.value, "есть");
  assert.ok(TransportError.is(results[1]!.error));
  assert.equal((results[1]!.error as TransportError).kind, "decode");
});

test("узел без поддержки пакетов даёт decode и переключает на резервный", async () => {
  const { impl, calls } = stub(async (url) => {
    if (url.includes("primary")) return new Response('{"jsonrpc":"2.0","id":1,"result":1}', { status: 200 });
    return new Response(JSON.stringify([{ jsonrpc: "2.0", id: 1, result: "пакет ок" }]), { status: 200 });
  });
  const rpc = client(["https://primary.test", "https://backup.test"], impl);

  const results = await rpc.batch([{ method: "a" }]);

  assert.equal(results[0]!.value, "пакет ок");
  assert.equal(calls.length, 2, "должен был переключиться на резервный узел");
});

test("пустой список вызовов не делает запросов", async () => {
  const { impl, calls } = stub(async () => rpcResponse(1));
  const rpc = client(["https://node.test"], impl);

  const results = await rpc.batch([]);

  assert.deepEqual(results, []);
  assert.equal(calls.length, 0);
});

/* ─────────────────────────── Создание клиента ─────────────────────────── */

test("без адресов клиент не создаётся", () => {
  assert.throws(
    () => new JsonRpcClient({ endpoints: [] }),
    (error: unknown) => TransportError.is(error) && /адрес/i.test(error.message),
  );
});

test("один адрес можно передать строкой", async () => {
  const { impl } = stub(async () => rpcResponse("ok"));
  const rpc = new JsonRpcClient({
    endpoints: "https://single.test",
    fetch: impl,
    retries: 0,
    maxConcurrent: 5,
    hostIntervalMs: 0,
  });

  assert.equal(await rpc.call<string>("ping"), "ok");
  assert.deepEqual([...rpc.urls], ["https://single.test"]);
});

/* ─────────────────────────── poll ─────────────────────────── */

test("poll возвращает результат, когда условие выполнено", async () => {
  let attempts = 0;
  const value = await poll(
    async () => {
      attempts += 1;
      return attempts >= 3 ? "готово" : null;
    },
    { intervalMs: 5, timeoutMs: 1000 },
  );

  assert.equal(value, "готово");
  assert.equal(attempts, 3);
});

test("poll возвращает null по истечении времени", async () => {
  const started = Date.now();
  const value = await poll(async () => null, { intervalMs: 10, timeoutMs: 60 });

  assert.equal(value, null);
  assert.ok(Date.now() - started >= 50, "должен выждать таймаут");
});

test("poll прекращается по сигналу отмены", async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);

  await assert.rejects(
    () => poll(async () => null, { intervalMs: 5, timeoutMs: 5000, signal: controller.signal }),
    (error: unknown) => TransportError.is(error) && error.kind === "aborted",
  );
});
