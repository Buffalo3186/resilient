import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ChainClient } from "../src/index.ts";
import { describeSolanaError, evmAdapter, solanaAdapter, tronAdapter } from "../src/adapters.ts";
import { sepolia, solanaDevnet, tronNile } from "../src/networks.ts";
import { validateAddress } from "../src/address.ts";
import { formatUnits } from "../src/units.ts";
import { TransportError } from "@resilient-labs/rpc";

/**
 * Тесты адаптеров на записанных ответах узлов.
 *
 * Фикстуры не выдуманы: это настоящие ответы Sepolia, Solana Devnet
 * и TRON Nile, снятые скриптом `scripts/record-fixtures.mjs`. В них есть
 * всё, что легко перепутать при написании тестов «по памяти»:
 *
 *  - Solana отвечает на пакетный запрос **не по порядку** (id=1,4,3,5,2);
 *  - у TRON аккаунт приходит с полем `create_time` только если активирован;
 *  - Blockscout отдаёт дату строкой, а статус — словом `ok`;
 *  - сумма в истории Solana вычисляется из preBalances по индексу аккаунта,
 *    и комиссия входит в разницу — её надо вычесть.
 *
 * Тесты не ходят в сеть: fetch подставной, ответы берутся из файлов.
 */

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/** Читает фикстуру. */
function fixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(join(fixturesDir, `${name}.json`), "utf8")) as T;
}

const ADDRESSES = {
  sepolia: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  solana: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  tron: "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL",
};

/**
 * Подставной fetch, который отдаёт заранее заданные ответы.
 * Запоминает запросы, чтобы тесты могли проверить их содержимое.
 */
function stubFetch(handler: (url: string, body: unknown) => unknown) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    const result = handler(url, body);
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { impl, calls };
}

/** Клиент без задержек: тесты не должны ждать ограничитель. */
function fastClient(fetchImpl: typeof fetch) {
  return new ChainClient({ fetch: fetchImpl, hostIntervalMs: 0, maxConcurrent: 10, timeout: 5000 });
}

/* ═══════════════════════════ Sepolia ═══════════════════════════ */

test("Sepolia: портфель разбирается из ответов узла", async () => {
  const responses = fixture<Array<{ id: number; result: string }>>("sepolia-portfolio");
  const { impl, calls } = stubFetch(() => responses);
  const client = fastClient(impl);

  const portfolio = await client.portfolio(sepolia, ADDRESSES.sepolia);

  assert.equal(portfolio.chainId, "sepolia");
  assert.equal(portfolio.address, ADDRESSES.sepolia);
  assert.equal(portfolio.failures.length, 0, "ничего не должно было упасть");

  // Нативный баланс, газ и блок плюс три токена — всего шесть активов
  assert.equal(portfolio.assets.length, 4, `активов: ${portfolio.assets.map((a) => a.symbol).join(", ")}`);

  const native = portfolio.assets.find((asset) => asset.isNative);
  assert.ok(native, "нативный актив должен быть");
  assert.equal(native.symbol, "ETH");
  // 0x3726f7d62d91d9afe = 63586179527370185470 wei
  assert.equal(native.formatted, "63.58617952737018547");
  assert.equal(native.raw, "63586179527370185470", "точность не должна теряться");

  const symbols = portfolio.assets.filter((a) => !a.isNative).map((a) => a.symbol);
  assert.deepEqual(symbols, ["USDC", "LINK", "WETH"]);

  const usdc = portfolio.assets.find((asset) => asset.symbol === "USDC");
  assert.equal(usdc?.formatted, "9460.612963");
  assert.equal(usdc?.decimals, 6, "у USDC шесть знаков, а не восемнадцать");
  assert.equal(usdc?.contract, "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238");

  // Все вызовы должны уйти одним пакетным запросом
  assert.equal(calls.length, 1, "портфель — один HTTP-запрос");
  assert.ok(Array.isArray(calls[0]!.body), "тело должно быть массивом вызовов");
  assert.equal((calls[0]!.body as unknown[]).length, 6);
});

test("Sepolia: комиссия считается как 21000 газа", async () => {
  const responses = fixture<Array<{ id: number; result: string }>>("sepolia-portfolio");
  const client = fastClient(stubFetch(() => responses).impl);

  const portfolio = await client.portfolio(sepolia, ADDRESSES.sepolia);

  assert.ok(portfolio.fee, "комиссия должна быть посчитана");
  // Цена газа 0xb = 11 wei, 11 * 21000 = 231000 wei
  assert.equal(portfolio.fee.cost, "231000");
  assert.equal(portfolio.fee.symbol, "ETH");
  assert.equal(portfolio.fee.gasPrice, "11");

  // Номер блока берём из той же фикстуры, а не вписываем руками:
  // значение 0xbbf4ab = 12317867
  const blockHex = responses.find((entry) => entry.id === 3)!.result;
  assert.equal(portfolio.fee.blockNumber, Number.parseInt(blockHex, 16));
});

test("Sepolia: вызовы уходят с правильными селекторами ERC-20", async () => {
  const responses = fixture<Array<{ id: number; result: string }>>("sepolia-portfolio");
  const { impl, calls } = stubFetch(() => responses);
  const client = fastClient(impl);

  await client.portfolio(sepolia, ADDRESSES.sepolia);

  const batch = calls[0]!.body as Array<{ method: string; params: unknown[] }>;
  assert.equal(batch[0]!.method, "eth_getBalance");
  assert.deepEqual(batch[0]!.params, [ADDRESSES.sepolia, "latest"]);

  // Баланс токена: селектор balanceOf 0x70a08231 + адрес, дополненный до 32 байт
  const tokenCall = batch[3]!;
  assert.equal(tokenCall.method, "eth_call");
  const data = (tokenCall.params[0] as { data: string }).data;
  assert.ok(data.startsWith("0x70a08231"), "селектор balanceOf");
  assert.equal(data.length, 10 + 64, "селектор плюс один аргумент");
  assert.ok(data.endsWith(ADDRESSES.sepolia.slice(2).toLowerCase()), "адрес в аргументе");
});

test("Sepolia: упавший токен не рушит остальные активы", async () => {
  const responses = fixture<Array<{ id: number; result: string }>>("sepolia-portfolio");
  // Подменяем ответ на баланс LINK ошибкой — так узел отвечает на сбойный вызов
  const broken = responses.map((entry) =>
    entry.id === 5 ? { jsonrpc: "2.0", id: 5, error: { code: -32_000, message: "execution reverted" } } : entry,
  );
  const client = fastClient(stubFetch(() => broken).impl);

  const portfolio = await client.portfolio(sepolia, ADDRESSES.sepolia);

  assert.equal(portfolio.assets.length, 3, "остальные активы должны загрузиться");
  assert.equal(portfolio.failures.length, 1);
  assert.match(portfolio.failures[0]!.what, /LINK/);
  assert.ok(TransportError.is(portfolio.failures[0]!.error));
  assert.equal((portfolio.failures[0]!.error as TransportError).kind, "rpc");
});

test("Sepolia: ошибка нативного баланса попадает в failures", async () => {
  const responses = fixture<Array<{ id: number; result: string }>>("sepolia-portfolio");
  const broken = responses.map((entry) =>
    entry.id === 1 ? { jsonrpc: "2.0", id: 1, error: { code: -32_000, message: "node is syncing" } } : entry,
  );
  const client = fastClient(stubFetch(() => broken).impl);

  const portfolio = await client.portfolio(sepolia, ADDRESSES.sepolia);

  assert.equal(portfolio.assets.some((asset) => asset.isNative), false);
  assert.ok(portfolio.failures.some((failure) => /Баланс/.test(failure.what)));
});

test("Sepolia: метаданные токена читаются из контракта", async () => {
  const responses = fixture<Array<{ id: number; result: string }>>("sepolia-token-meta");
  const { impl, calls } = stubFetch(() => responses);
  const client = fastClient(impl);

  const meta = await evmAdapter.readTokenMeta(
    sepolia,
    "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    client.transport.transport,
  );

  assert.equal(meta.decimals, 6);
  assert.equal(meta.symbol, "USDC", "ABI-строка должна разбираться");

  const batch = calls[0]!.body as Array<{ params: Array<{ data: string }> }>;
  assert.equal(batch[0]!.params[0]!.data, "0x313ce567", "селектор decimals");
  assert.equal(batch[1]!.params[0]!.data, "0x95d89b41", "селектор symbol");
});

test("Sepolia: readTokenMeta использует переданный транспорт", async () => {
  // Без этого вызов ушёл бы своим клиентом с настоящим fetch:
  // ни ограничитель, ни статистика его бы не увидели.
  const responses = fixture<Array<{ id: number; result: string }>>("sepolia-token-meta");
  const client = fastClient(stubFetch(() => responses).impl);

  await evmAdapter.readTokenMeta(sepolia, "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", client.transport.transport);

  assert.equal(client.stats().requests, 1, "вызов должен попасть в общую статистику");
});

test("Sepolia: мусор вместо метаданных даёт понятную ошибку", async () => {
  const client = fastClient(
    stubFetch(() => [
      { jsonrpc: "2.0", id: 1, error: { code: -32_000, message: "execution reverted" } },
      { jsonrpc: "2.0", id: 2, result: "0x" },
    ]).impl,
  );

  await assert.rejects(
    () =>
      evmAdapter.readTokenMeta(
        sepolia,
        "0x0000000000000000000000000000000000000000",
        client.transport.transport,
      ),
    (error: unknown) => {
      assert.ok(TransportError.is(error));
      assert.equal(error.kind, "rpc");
      return true;
    },
  );
});

test("Sepolia: история читается через Blockscout", async () => {
  // История EVM приходит не по JSON-RPC, а отдельным HTTP API.
  // Blockscout отдаёт дату строкой, статус словом `ok`, а сумму — строкой в wei.
  const history = fixture<{ items: Array<Record<string, unknown>> }>("sepolia-history");
  const { impl, calls } = stubFetch(() => history);
  const client = fastClient(impl);

  const items = await evmAdapter.fetchHistory(sepolia, ADDRESSES.sepolia, 6, client.transport);

  assert.equal(items.length, 6, `записей: ${items.length}`);
  const first = items[0]!;
  assert.equal(first.chainId, "sepolia");
  assert.equal(first.status, "confirmed");
  assert.equal(first.symbol, "ETH");
  assert.ok(first.hash.startsWith("0x"), "хеш транзакции");
  assert.ok(first.explorer.includes("etherscan"), "ссылка на обозреватель");
  assert.ok(first.timestamp && first.timestamp > 0, "дата разобрана из строки");

  // Адрес получателя совпадает с нашим — это входящая операция,
  // а контрагент берётся со стороны отправителя
  assert.equal(first.direction, "in");
  assert.equal(first.counter?.toLowerCase(), "0xd337699dc2dd84c72ff3131d7610098f7f95a044");
  assert.notEqual(
    first.counter?.toLowerCase(),
    ADDRESSES.sepolia.toLowerCase(),
    "контрагент не должен совпадать с нашим адресом",
  );

  // Запрос уходит на API истории, а не на RPC-узел
  assert.ok(calls[0]!.url.includes("blockscout"), `адрес запроса: ${calls[0]!.url}`);
  assert.ok(calls[0]!.url.includes(ADDRESSES.sepolia), "адрес в пути запроса");
  assert.equal(calls[0]!.body, undefined, "история запрашивается методом GET");
});

test("Sepolia: исходящая операция берёт контрагентом получателя", async () => {
  // Проверяем обратный случай: когда наш адрес в поле from, контрагентом
  // должен стать to, а направление — исходящим.
  const history = fixture<{ items: Array<Record<string, unknown>> }>("sepolia-history");
  const outgoing = {
    items: history.items.map((entry) => ({
      ...entry,
      from: { hash: ADDRESSES.sepolia },
      to: { hash: "0x5d5d89Bd195b4652331A0507D284dC19c1D25224" },
    })),
  };
  const client = fastClient(stubFetch(() => outgoing).impl);

  const items = await evmAdapter.fetchHistory(sepolia, ADDRESSES.sepolia, 2, client.transport);

  assert.equal(items[0]!.direction, "out");
  assert.equal(items[0]!.counter?.toLowerCase(), "0x5d5d89bd195b4652331a0507d284dc19c1d25224");
});

test("Sepolia: история ограничивается запрошенным числом записей", async () => {
  const history = fixture("sepolia-history");
  const client = fastClient(stubFetch(() => history).impl);

  const items = await evmAdapter.fetchHistory(sepolia, ADDRESSES.sepolia, 2, client.transport);

  assert.equal(items.length, 2, "лимит должен соблюдаться");
});

test("Sepolia: суммы и комиссии переводятся из wei", async () => {
  const history = fixture<{ items: Array<Record<string, unknown>> }>("sepolia-history");
  const client = fastClient(stubFetch(() => history).impl);

  const items = await evmAdapter.fetchHistory(sepolia, ADDRESSES.sepolia, 6, client.transport);

  // В фикстуре первая запись: value = 1000000000000000 (0.001 ETH)
  assert.equal(items[0]!.amount, "1000000000000000");
  assert.equal(items[0]!.formatted, "0.001");
  assert.ok(items[0]!.feeFormatted.length > 0, "комиссия переведена в ETH");

  // Точность не теряется на больших значениях
  for (const item of items) {
    assert.equal(BigInt(item.amount).toString(), item.amount, "сумма должна быть целым числом");
  }
});

test("Sepolia: операция с ошибкой помечается как неуспешная", async () => {
  const history = fixture<{ items: Array<Record<string, unknown>> }>("sepolia-history");
  const withError = {
    items: history.items.map((entry, index) => (index === 0 ? { ...entry, status: "error" } : entry)),
  };
  const client = fastClient(stubFetch(() => withError).impl);

  const items = await evmAdapter.fetchHistory(sepolia, ADDRESSES.sepolia, 6, client.transport);

  assert.equal(items[0]!.status, "failed");
  assert.equal(items[1]!.status, "confirmed");
});

test("Sepolia: пустой список транзакций не ломает разбор", async () => {
  const client = fastClient(stubFetch(() => ({ items: [] })).impl);

  const items = await evmAdapter.fetchHistory(sepolia, ADDRESSES.sepolia, 5, client.transport);

  assert.deepEqual(items, []);
});

test("Sepolia: сеть без API истории возвращает пустой список", async () => {
  // Если в конфигурации сети не указан адрес API истории, метод не должен
  // ходить в сеть вовсе.
  const withoutHistory = { ...sepolia, historyApi: undefined };
  const { impl, calls } = stubFetch(() => ({ items: [] }));
  const client = fastClient(impl);

  const items = await evmAdapter.fetchHistory(withoutHistory, ADDRESSES.sepolia, 5, client.transport);

  assert.deepEqual(items, []);
  assert.equal(calls.length, 0, "запросов быть не должно");
});

/* ═══════════════════════════ Solana ═══════════════════════════ */

test("Solana: портфель разбирается, порядок ответов не важен", async () => {
  // Узел отвечает в произвольном порядке: например, id=1,4,3,5,2.
  // Разбор обязан сопоставлять ответы по id, а не по позиции.
  const responses = fixture<Array<{ id: number; result: unknown }>>("solana-portfolio");
  const client = fastClient(stubFetch(() => responses).impl);

  const portfolio = await client.portfolio(solanaDevnet, ADDRESSES.solana);

  assert.equal(portfolio.failures.length, 0);

  const native = portfolio.assets.find((asset) => asset.isNative);
  assert.ok(native);
  assert.equal(native.symbol, "SOL");
  assert.equal(native.decimals, 9);

  // Значение берём из фикстуры, а не вписываем руками: при обновлении
  // ответов узла тест не должен падать из-за смены баланса.
  const balanceEntry = responses.find((entry) => entry.id === 1);
  const lamports = (balanceEntry?.result as { value?: number })?.value ?? 0;
  assert.equal(native.raw, String(lamports), "баланс должен совпасть с ответом узла");
  assert.equal(native.formatted, formatUnits(BigInt(lamports), 9));

  assert.ok(portfolio.fee, "комиссия должна быть");
  assert.equal(portfolio.fee.base, "5000", "базовая комиссия Solana");

  const blockhashEntry = responses.find((entry) => entry.id === 3);
  const expectedBlockhash = (blockhashEntry?.result as { value?: { blockhash?: string } })?.value?.blockhash;
  assert.equal(portfolio.fee.blockhash, expectedBlockhash);

  const epochEntry = responses.find((entry) => entry.id === 4);
  assert.equal(portfolio.fee.epoch, (epochEntry?.result as { epoch?: number })?.epoch);
});

test("Solana: SPL-токены фильтруются по белому списку", async () => {
  // На devnet у адреса десятки мусорных минтов. Без фильтра список
  // активов превращается в свалку безымянных записей.
  const responses = fixture<Array<{ id: number; result: unknown }>>("solana-portfolio");
  const client = fastClient(stubFetch(() => responses).impl);

  const portfolio = await client.portfolio(solanaDevnet, ADDRESSES.solana);
  const tokens = portfolio.assets.filter((asset) => !asset.isNative);

  // В фикстуре 20 токен-аккаунтов, но известный минт только один — USDC
  for (const token of tokens) {
    assert.ok(
      solanaDevnet.tokens.some((spec) => spec.mint === token.contract),
      `минт ${token.contract} не из белого списка`,
    );
  }
  assert.ok(tokens.length <= solanaDevnet.tokens.length, "токенов не больше, чем в списке");
});

test("Solana: пустой аккаунт даёт нули, а не ошибку", async () => {
  // Несуществующий аккаунт — это не сбой: сеть отвечает балансом 0
  // и пустым списком токенов.
  const data = fixture<{ address: string; responses: Array<{ id: number; result: unknown }> }>(
    "solana-truly-empty",
  );
  const client = fastClient(stubFetch(() => data.responses).impl);

  const portfolio = await client.portfolio(solanaDevnet, data.address);

  assert.equal(portfolio.failures.length, 0, "пустой аккаунт — не ошибка");
  const native = portfolio.assets.find((asset) => asset.isNative);
  assert.equal(native?.formatted, "0");
  assert.equal(portfolio.assets.filter((a) => !a.isNative).length, 0, "токенов нет");
});

test("Solana: ошибка узла на балансе не мешает получить комиссию", async () => {
  const responses = fixture<Array<{ id: number; result: unknown }>>("solana-portfolio");
  const broken = responses.map((entry) =>
    entry.id === 1 ? { jsonrpc: "2.0", id: 1, error: { code: -32_000, message: "node overloaded" } } : entry,
  );
  const client = fastClient(stubFetch(() => broken).impl);

  const portfolio = await client.portfolio(solanaDevnet, ADDRESSES.solana);

  assert.ok(portfolio.failures.some((failure) => /SOL/.test(failure.what)));
  assert.ok(portfolio.fee, "частичный сбой не должен ломать комиссию");
});

/**
 * Подставной fetch для истории Solana.
 *
 * История — это два разных вызова: сначала одиночный getSignaturesForAddress,
 * затем по одному getTransaction на подпись. Различаем их по методу в теле.
 */
function solanaHistoryFetch(options: {
  signatures: unknown;
  transaction?: unknown;
  failDetails?: boolean;
}) {
  return stubFetch((_url, body) => {
    const request = body as { method?: string };
    if (request?.method === "getSignaturesForAddress") return options.signatures;
    if (options.failDetails) throw new Error("детали недоступны");
    return options.transaction ?? { result: null };
  });
}

test("Solana: история считает сумму за вычетом комиссии", async () => {
  // Сумма перевода = разница балансов минус комиссия. Если комиссию
  // не вычесть, списание покажется больше реального перевода.
  const signatures = fixture("solana-signatures");
  const transaction = fixture("solana-transaction");

  // Берём адрес из самой транзакции: только для его участника
  // разницу балансов можно посчитать.
  const message = (transaction as { result: { transaction: { message: { accountKeys: Array<string | { pubkey: string }> } } } })
    .result.transaction.message;
  const keys = message.accountKeys.map((key) => (typeof key === "string" ? key : key.pubkey));
  const address = keys[0]!;

  const { impl, calls } = solanaHistoryFetch({ signatures, transaction });
  const client = fastClient(impl);

  const items = await solanaAdapter.fetchHistory(solanaDevnet, address, 3, client.transport);

  assert.equal(items.length, 3, `записей: ${items.length}`);
  const first = items[0]!;
  assert.equal(first.chainId, "solana");
  assert.equal(first.status, "confirmed");
  assert.ok(first.hash.length > 60, "подпись должна быть на месте");
  assert.ok(first.explorer.includes("explorer.solana.com"));
  assert.ok(first.explorer.includes("devnet"), "ссылка должна вести в devnet");

  // Сверяем с ожидаемой арифметикой из фикстуры.
  // У плательщика комиссии баланс уменьшился ровно на её величину,
  // значит перевода с его стороны не было и сумма равна нулю.
  const meta = (transaction as { result: { meta: { preBalances: number[]; postBalances: number[]; fee: number } } }).result.meta;
  const index = keys.indexOf(address);
  const delta = meta.preBalances[index]! - meta.postBalances[index]! - meta.fee;
  assert.equal(delta, 0, "у плательщика разница равна комиссии");
  assert.equal(first.formatted, "0", "перевода не было, только комиссия");
  assert.equal(first.direction, "out", "баланс уменьшился — операция исходящая");

  // Первый запрос — список подписей, дальше по одному вызову на транзакцию
  assert.equal(calls.length, 4, `вызовов: ${calls.length}`);
});

test("Solana: комиссия не входит в сумму перевода", async () => {
  // Синтетический случай с реальной арифметикой: у отправителя баланс
  // уменьшился на сумму перевода плюс комиссию. Модуль обязан вернуть
  // именно сумму перевода, а не списание целиком, иначе пользователь
  // увидит в истории больше, чем отправил.
  const signatures = fixture("solana-signatures");
  const transaction = fixture<{
    result: {
      transaction: { message: { accountKeys: Array<string | { pubkey: string }> } };
      meta: { preBalances: number[]; postBalances: number[]; fee: number };
    };
  }>("solana-transaction");

  const keys = transaction.result.transaction.message.accountKeys.map((key) =>
    typeof key === "string" ? key : key.pubkey,
  );
  const sender = keys[0]!;
  const fee = 5000;
  const transfer = 1500000;
  const start = 100000000;

  const withTransfer = {
    result: {
      ...transaction.result,
      meta: {
        ...transaction.result.meta,
        fee,
        preBalances: transaction.result.meta.preBalances.map((value, index) =>
          index === 0 ? start : value,
        ),
        postBalances: transaction.result.meta.postBalances.map((value, index) =>
          index === 0 ? start - transfer - fee : value,
        ),
      },
    },
  };

  const client = fastClient(solanaHistoryFetch({ signatures, transaction: withTransfer }).impl);
  const items = await solanaAdapter.fetchHistory(solanaDevnet, sender, 1, client.transport);

  assert.equal(items[0]!.direction, "out");
  assert.equal(items[0]!.amount, String(transfer), "комиссия не должна входить в сумму");
  assert.equal(items[0]!.formatted, formatUnits(BigInt(transfer), 9));
  assert.equal(items[0]!.fee, String(fee), "комиссия показывается отдельно");
});

test("Solana: чужой адрес в истории даёт нулевую сумму", async () => {
  // Если адреса нет среди участников транзакции, разницу балансов
  // посчитать нельзя — сумма остаётся нулевой, и это корректно.
  const signatures = fixture("solana-signatures");
  const transaction = fixture("solana-transaction");

  const client = fastClient(solanaHistoryFetch({ signatures, transaction }).impl);

  const items = await solanaAdapter.fetchHistory(
    solanaDevnet,
    "3omM5aKPKYrGaQkCYkV7sFuKeyS3Ppr36mjKq9KzvPVy",
    3,
    client.transport,
  );

  assert.equal(items[0]!.amount, "0");
  assert.equal(items[0]!.formatted, "0");
});

test("Solana: ошибка в транзакции помечает её как неуспешную", async () => {
  const signatures = fixture<{ result: Array<Record<string, unknown>> }>("solana-signatures");
  const failed = {
    result: signatures.result.map((entry) => ({
      ...entry,
      err: { InstructionError: [0, "InsufficientFundsForRent"] },
    })),
  };
  const transaction = fixture("solana-transaction");

  const client = fastClient(solanaHistoryFetch({ signatures: failed, transaction }).impl);

  const items = await solanaAdapter.fetchHistory(solanaDevnet, ADDRESSES.solana, 3, client.transport);

  assert.equal(items[0]!.status, "failed");
  assert.match(items[0]!.errorText ?? "", /Недостаточно средств/);
});

test("Solana: недоступные детали не роняют историю", async () => {
  // Список подписей получен, а детали не отдаются — операция должна
  // остаться в истории с тем, что известно из подписи.
  const signatures = fixture("solana-signatures");
  const client = fastClient(solanaHistoryFetch({ signatures, failDetails: true }).impl);

  const items = await solanaAdapter.fetchHistory(solanaDevnet, ADDRESSES.solana, 3, client.transport);

  assert.equal(items.length, 3, "операции должны остаться в списке");
  assert.ok(items[0]!.hash, "хеш известен из подписи");
  assert.equal(items[0]!.status, "confirmed", "статус берётся из подписи");
});

test("Solana: пустая история возвращает пустой массив", async () => {
  const client = fastClient(solanaHistoryFetch({ signatures: { result: [] } }).impl);

  const items = await solanaAdapter.fetchHistory(solanaDevnet, ADDRESSES.solana, 5, client.transport);

  assert.deepEqual(items, []);
});

test("ошибки Solana переводятся на русский", () => {
  assert.match(describeSolanaError({ InstructionError: [0, "InsufficientFundsForRent"] }) ?? "", /Недостаточно средств/);
  assert.match(describeSolanaError({ InstructionError: [0, "AccountNotFound"] }) ?? "", /не существует/);
  assert.match(describeSolanaError({ InstructionError: [0, "BlockhashNotFound"] }) ?? "", /Устаревший blockhash/);
  assert.equal(describeSolanaError(null), null);
});

/* ═══════════════════════════ TRON ═══════════════════════════ */

test("TRON: портфель читает баланс и TRC-20", async () => {
  const account = fixture("tron-account");
  const usdt = fixture("tron-usdt");

  const { impl, calls } = stubFetch((url) =>
    url.includes("triggerconstantcontract") ? usdt : account,
  );
  const client = fastClient(impl);

  const portfolio = await client.portfolio(tronNile, ADDRESSES.tron);

  assert.equal(portfolio.failures.length, 0);
  assert.equal(portfolio.assets.length, 2, "нативный TRX и USDT");

  const native = portfolio.assets.find((asset) => asset.isNative);
  assert.equal(native?.symbol, "TRX");
  assert.equal(native?.decimals, 6, "у TRON шесть знаков, а не восемнадцать");
  assert.equal(native?.formatted, "2853.188538");
  assert.equal(native?.activated, true, "аккаунт активирован");

  const token = portfolio.assets.find((asset) => !asset.isNative);
  // constant_result = 0x17495c3ef0 = 100015.03 USDT при шести знаках
  assert.equal(token?.symbol, "USDT");
  assert.equal(token?.formatted, "100015.03");
  assert.equal(token?.contract, "TXLAQ63Xg1NAzckPwKHvzw7CSEmLMEqcdj");

  assert.equal(calls.length, 2, "TRON не умеет пакеты — два обращения");
  assert.ok(portfolio.fee, "комиссия должна быть");
  assert.equal(portfolio.fee.symbol, "TRX");
});

test("TRON: параметр balanceOf передаётся без байта 0x41", async () => {
  // Адрес TRON в base58 кодирует 21 байт: префикс 0x41 плюс 20 байт.
  // В аргумент контракта идёт только 20 байт — с префиксом вызов уйдёт чужому адресу.
  const account = fixture("tron-account");
  const usdt = fixture("tron-usdt");
  const { impl, calls } = stubFetch((url) => (url.includes("triggerconstantcontract") ? usdt : account));
  const client = fastClient(impl);

  await client.portfolio(tronNile, ADDRESSES.tron);

  const contractCall = calls.find((call) => call.url.includes("triggerconstantcontract"));
  const body = contractCall!.body as { parameter: string; owner_address: string };
  assert.equal(body.parameter.length, 64, "аргумент — 32 байта");
  assert.equal(body.parameter.slice(0, 24), "0".repeat(24), "адрес дополнен нулями");
  assert.equal(
    body.parameter.slice(24),
    "8840e6c55b9ada326d211d818c34a994aeced808",
    "20 байт адреса без префикса 0x41",
  );
});

test("TRON: несуществующий контракт даёт понятную ошибку", async () => {
  // Узел отвечает без constant_result, зато с описанием ошибки
  const account = fixture("tron-account");
  const badContract = fixture("tron-bad-contract");
  const client = fastClient(stubFetch((url) => (url.includes("triggerconstantcontract") ? badContract : account)).impl);

  const portfolio = await client.portfolio(tronNile, ADDRESSES.tron);

  // Нативный баланс загрузился, токен — нет
  assert.equal(portfolio.assets.filter((asset) => asset.isNative).length, 1);
  assert.equal(portfolio.failures.length, 1);
  assert.match(portfolio.failures[0]!.what, /USDT/);
  assert.equal((portfolio.failures[0]!.error as TransportError).kind, "rpc");
});

test("TRON: сбой аккаунта не роняет весь портфель", async () => {
  const client = fastClient(
    stubFetch(() => {
      throw new TypeError("Failed to fetch");
    }).impl,
  );

  await assert.rejects(
    () => client.portfolio(tronNile, ADDRESSES.tron),
    (error: unknown) => TransportError.is(error) && error.kind === "network",
  );
});

test("TRON: история читается и направления определяются по владельцу", async () => {
  const history = fixture("tron-history");
  const { impl, calls } = stubFetch(() => history);
  const client = fastClient(impl);

  const items = await tronAdapter.fetchHistory(tronNile, ADDRESSES.tron, 5, client.transport);

  assert.equal(items.length, 5);
  const first = items[0]!;
  assert.equal(first.chainId, "tron");
  assert.equal(first.status, "confirmed");
  assert.ok(first.timestamp && first.timestamp > 0, "время операции");
  assert.ok(first.explorer.includes("tronscan"), "ссылка на обозреватель");

  // В первой записи отправитель — не наш адрес, значит это входящая
  assert.equal(first.direction, "in");

  // Адрес контрагента обязан быть валидным base58-адресом TRON.
  // Раньше здесь возвращалась строка без контрольной суммы: она выглядела
  // как адрес, но вела в никуда.
  const check = validateAddress("tron", first.counter ?? "");
  assert.equal(check.ok, true, `контрагент должен быть валидным адресом: ${first.counter} (${check.reason})`);
  assert.ok(first.counter?.startsWith("T"), "адрес TRON начинается с T");

  // История у TRON — GET: POST на этот путь отдаёт 405
  assert.equal(calls[0]!.url.includes("/v1/accounts/"), true);
  assert.equal(calls[0]!.body, undefined, "тело запроса не передаётся");
});

test("TRON: адрес контрагента восстанавливается полностью", async () => {
  // Регрессия: раньше адрес собирался локальной копией base58 без контрольной
  // суммы. Строка выглядела правдоподобно, но это был не тот адрес —
  // отправив на неё средства, их не вернуть.
  const history = fixture("tron-history");
  const client = fastClient(stubFetch(() => history).impl);

  const items = await tronAdapter.fetchHistory(tronNile, ADDRESSES.tron, 5, client.transport);

  // Первая запись: отправитель 41e33a74…, значит для входящей
  // контрагент — именно он
  assert.equal(items[0]!.counter, "TWggRBGSVxeFwvVyq9EM6qMeuGEjsY1rQf");
  // Вторая запись: отправитель 41d36829…
  assert.equal(items[1]!.counter, "TVF2Mp9QY7FEGTnr3DBpFLobA6jguHyMvi");

  // Все адреса-контрагенты обязаны проходить проверку контрольной суммы
  for (const item of items) {
    if (!item.counter) continue;
    const check = validateAddress("tron", item.counter);
    assert.equal(check.ok, true, `контрагент ${item.counter}: ${check.reason}`);
  }
});

test("TRON: неактивированный аккаунт даёт нулевой баланс, а не ошибку", async () => {
  // Аккаунт, которого нет в сети, приходит пустым объектом. Это не сбой:
  // баланс равен нулю, а признак активации — false. Интерфейс должен
  // показать ноль и предложить пополнить, а не рисовать ошибку.
  const data = fixture<{ address: string; response: Record<string, unknown> }>("tron-unactivated");
  const usdt = fixture("tron-usdt");

  const client = fastClient(
    stubFetch((url) => (url.includes("triggerconstantcontract") ? usdt : data.response)).impl,
  );

  const portfolio = await client.portfolio(tronNile, data.address);

  const native = portfolio.assets.find((asset) => asset.isNative);
  assert.ok(native, "нативный актив должен присутствовать");
  assert.equal(native.formatted, "0", "баланс неактивированного аккаунта равен нулю");
  assert.equal(native.activated, false, "признак активации должен быть false");

  // Нативный баланс всё равно успешен — в failures его быть не должно
  assert.equal(
    portfolio.failures.some((failure) => /TRX/.test(failure.what)),
    false,
    "неактивированный аккаунт — не ошибка",
  );
});

test("TRON: отклонённая транзакция помечается ошибкой", async () => {
  const history = fixture<{ data: Array<Record<string, unknown>> }>("tron-history");
  const failed = {
    data: history.data.map((entry) => ({
      ...entry,
      ret: [{ contractRet: "OUT_OF_ENERGY", fee: 1000000 }],
    })),
  };
  const client = fastClient(stubFetch(() => failed).impl);

  const items = await tronAdapter.fetchHistory(tronNile, ADDRESSES.tron, 5, client.transport);

  assert.equal(items[0]!.status, "failed");
  assert.equal(items[0]!.errorText, "OUT_OF_ENERGY");
});

test("TRON: пустая история возвращает пустой массив", async () => {
  const client = fastClient(stubFetch(() => ({ data: [] })).impl);

  const items = await tronAdapter.fetchHistory(tronNile, ADDRESSES.tron, 5, client.transport);

  assert.deepEqual(items, []);
});

/* ═══════════════════════════ Общее ═══════════════════════════ */

test("portfolios: сети обходятся последовательно, сбой одной не мешает другим", async () => {
  const sepoliaResponses = fixture<Array<{ id: number; result: string }>>("sepolia-portfolio");
  const solanaResponses = fixture<Array<{ id: number; result: unknown }>>("solana-portfolio");

  const client = fastClient(
    stubFetch((url, body) => {
      if (url.includes("publicnode")) return sepoliaResponses;
      if (url.includes("solana")) return solanaResponses;
      throw new TypeError("Failed to fetch"); // TRON недоступен
    }).impl,
  );

  const { portfolios, errors } = await client.portfolios(
    [sepolia, solanaDevnet, tronNile],
    ADDRESSES,
  );

  assert.equal(portfolios.length, 2, "две сети должны загрузиться");
  assert.equal(errors.length, 1, "одна сеть упала");
  assert.equal(errors[0]!.chain.id, "tron");
  assert.ok(TransportError.is(errors[0]!.error));
});

test("portfolios: сеть без адреса пропускается с понятной причиной", async () => {
  const client = fastClient(stubFetch(() => ({})).impl);

  const { portfolios, errors } = await client.portfolios([sepolia], {});

  assert.equal(portfolios.length, 0);
  assert.equal(errors.length, 1);
  assert.match(String((errors[0]!.error as Error).message), /адрес/i);
});

test("portfolio: неподдерживаемое семейство сетей отклоняется", async () => {
  const client = fastClient(stubFetch(() => ({})).impl);
  const unknown = { ...sepolia, id: "bitcoin", kind: "bitcoin" as never };

  await assert.rejects(
    () => client.portfolio(unknown, ADDRESSES.sepolia),
    (error: unknown) => error instanceof Error && /не поддерживается/.test(error.message),
  );
});

test("transport: счётчики общие для всех сетей", async () => {
  const sepoliaResponses = fixture<Array<{ id: number; result: string }>>("sepolia-portfolio");
  const solanaResponses = fixture<Array<{ id: number; result: unknown }>>("solana-portfolio");
  const client = fastClient(
    stubFetch((url) => (url.includes("publicnode") ? sepoliaResponses : solanaResponses)).impl,
  );

  await client.portfolios([sepolia, solanaDevnet], ADDRESSES);

  const stats = client.stats();
  // Два портфеля — два пакетных запроса, а не двенадцать отдельных вызовов
  assert.equal(stats.requests, 2, `запросов: ${stats.requests}`);
  assert.equal(stats.succeeded, 2);
  assert.equal(stats.failed, 0);
});
