// Проверка собранного пакета так, как его будет использовать заказчик:
// импорт из ESM и require из CJS, плюс реальный сценарий со сбоями.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JsonRpcClient, ResilientClient, TransportError, poll } from "../packages/rpc/dist/index.js";

const require = createRequire(import.meta.url);
const cjs = require("../packages/rpc/dist/index.cjs");

let passed = 0;
let failed = 0;

function check(name, condition, info = "") {
  if (condition) {
    passed += 1;
    console.log(`  OK   ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name} ${info}`);
  }
}

console.log("═══ 1. Импорт ESM ═══");
check("JsonRpcClient экспортируется", typeof JsonRpcClient === "function");
check("ResilientClient экспортируется", typeof ResilientClient === "function");
check("TransportError экспортируется", typeof TransportError === "function");
check("poll экспортируется", typeof poll === "function");

console.log("\n═══ 2. Импорт CJS ═══");
check("CJS: JsonRpcClient", typeof cjs.JsonRpcClient === "function");
check("CJS: TransportError", typeof cjs.TransportError === "function");
check("CJS и ESM — один и тот же API", Object.keys(cjs).length === 8, `ключей: ${Object.keys(cjs).length}`);

console.log("\n═══ 3. Сценарий: основной узел лёг, есть резервный ═══");
const calls = [];
const flakyFetch = async (url, init) => {
  calls.push(String(url));
  if (String(url).includes("primary")) {
    throw new TypeError("Failed to fetch");
  }
  const body = JSON.parse(String(init.body));
  const method = Array.isArray(body) ? body[0].method : body.method;
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: `ответ от резерва (${method})` }), {
    status: 200,
  });
};

const rpc = new JsonRpcClient({
  endpoints: ["https://primary.example.com", "https://backup.example.com"],
  fetch: flakyFetch,
  retries: 0,
  maxConcurrent: 5,
  hostIntervalMs: 0,
});
const answer = await rpc.call("eth_blockNumber");
check("запрос ушёл на резервный узел", String(answer).includes("резерв"), String(answer));
check("было два обращения", calls.length === 2, `обращений: ${calls.length}`);

console.log("\n═══ 4. Сценарий: 429 с Retry-After ═══");
let attempts = 0;
const rateLimited = async () => {
  attempts += 1;
  if (attempts === 1) {
    return new Response("slow down", { status: 429, headers: { "retry-after": "0" } });
  }
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "получилось" }), { status: 200 });
};
const rpc2 = new JsonRpcClient({
  endpoints: "https://limited.example.com",
  fetch: rateLimited,
  retries: 2,
  maxConcurrent: 5,
  hostIntervalMs: 0,
  rateLimitPauseMs: 10,
});
const retried = await rpc2.call("eth_chainId");
check("после 429 запрос повторён и прошёл", retried === "получилось", String(retried));
check("попыток было две", attempts === 2, `попыток: ${attempts}`);

console.log("\n═══ 5. Сценарий: все узлы недоступны ═══");
const deadFetch = async () => {
  throw new TypeError("Failed to fetch");
};
const rpc3 = new JsonRpcClient({
  endpoints: ["https://a.example.com", "https://b.example.com"],
  fetch: deadFetch,
  retries: 0,
  maxConcurrent: 5,
  hostIntervalMs: 0,
});
try {
  await rpc3.call("eth_blockNumber");
  check("ошибка выброшена", false, "запрос неожиданно прошёл");
} catch (error) {
  check("выброшен TransportError", TransportError.is(error));
  check("kind определён", Boolean(error.kind), error.kind);
  check("есть подсказка пользователю", typeof error.hint === "string" && error.hint.length > 10);
  console.log(`       вид: ${error.kind} · «${error.hint}»`);
}

console.log("\n═══ 6. Сценарий: пакетный запрос ═══");
const batchFetch = async (_url, init) => {
  const payload = JSON.parse(String(init.body));
  check("уходит массив вызовов", Array.isArray(payload), typeof payload);
  return new Response(
    JSON.stringify([
      { jsonrpc: "2.0", id: 1, result: "0x1" },
      { jsonrpc: "2.0", id: 2, result: "0x2" },
      { jsonrpc: "2.0", id: 3, error: { code: -32_000, message: "reverted" } },
    ]),
    { status: 200 },
  );
};
const rpc4 = new JsonRpcClient({
  endpoints: "https://batch.example.com",
  fetch: batchFetch,
  retries: 0,
  maxConcurrent: 5,
  hostIntervalMs: 0,
});
const batch = await rpc4.batch([{ method: "a" }, { method: "b" }, { method: "c" }]);
check("три результата", batch.length === 3, `получено: ${batch.length}`);
check("первый успешен", batch[0].value === "0x1");
check("ошибка только у третьего", TransportError.is(batch[2].error) && batch[1].value === "0x2");

console.log("\n═══ 7. Сценарий: ограничение нагрузки ═══");
let peak = 0;
let current = 0;
const slowFetch = async () => {
  current += 1;
  peak = Math.max(peak, current);
  await new Promise((r) => setTimeout(r, 15));
  current -= 1;
  return new Response("{}", { status: 200 });
};
const limited = new ResilientClient({
  fetch: slowFetch,
  maxConcurrent: 2,
  hostIntervalMs: 0,
  retries: 0,
});
await Promise.all(Array.from({ length: 6 }, (_, i) => limited.json(`https://load.example.com/${i}`)));
check("одновременных запросов не больше лимита", peak <= 2, `пик: ${peak}`);

console.log("\n═══ 8. Сценарий: частичный сбой ═══");
const partial = await limited.settle({
  good: async () => "данные",
  bad: async () => {
    throw new TypeError("Failed to fetch");
  },
});
check("успешная часть сохранена", partial.values.good === "работ" + "а" || partial.values.good === "данные");
check("ошибка попала отдельно", TransportError.is(partial.errors.bad));

console.log(`\n═══ ИТОГО: пройдено ${passed}, провалено ${failed} ═══`);
process.exit(failed ? 1 : 0);
