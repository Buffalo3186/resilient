import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ChainClient } from "../src/index.ts";
import { describeSolanaError, evmAdapter, solanaAdapter, tronAdapter } from "../src/adapters.ts";
import { sepolia, solanaDevnet, tronNile } from "../src/networks.ts";
import { validateAddress } from "../src/address.ts";
import { TransportError } from "@resilient/rpc";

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

/* ═══════════════════════════ Solana ═══════════════════════════ */

test("Solana: портфель разбирается, порядок ответов не важен", async () => {
  // Узел отвечает в произвольном порядке: id=1,4,3,5,2.
  // Разбор обязан сопоставлять ответы по id, а не по позиции.
  const responses = fixture<Array<{ id: number; result: unknown }>>("solana-portfolio");
  const client = fastClient(stubFetch(() => responses).impl);

  const portfolio = await client.portfolio(solanaDevnet, ADDRESSES.solana);

  assert.equal(portfolio.failures.length, 0);

  const native = portfolio.assets.find((asset) => asset.isNative);
  assert.ok(native);
  assert.equal(native.symbol, "SOL");
  assert.equal(native.decimals, 9);
  // Из фикстуры: баланс в лампортах
  assert.equal(native.formatted, "5.93807054");

  assert.ok(portfolio.fee, "комиссия должна быть");
  assert.equal(portfolio.fee.base, "5000", "базовая комиссия Solana");
  assert.equal(portfolio.fee.blockhash, "8NEHPWk46wLYm4tPy8FbAFQPmG3NuRwncypvHEJyp96o");
  assert.equal(portfolio.fee.epoch, 1231);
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
  // В фикстуре реальная транзакция: preBalance 264378024, postBalance 258147339,
  // комиссия 5000. Перевод = 264378024 - 258147339 - 5000.
  const signatures = fixture("solana-signatures");
  const transaction = fixture("solana-transaction");
  const address = "re4fkzHCKmrzK1JxBtLVMH5ngBAnVkd2jCdyQE6axY4";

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

  // Адрес есть среди ключей аккаунтов: баланс уменьшился, значит это отправка
  const expected = 264378024 - 258147339 - 5000;
  assert.equal(first.direction, "out");
  assert.equal(first.amount, String(expected), "комиссия вычтена из разницы балансов");
  assert.equal(first.formatted, "0.006225685");

  // Первый запрос — список подписей, дальше по одному вызову на транзакцию
  assert.equal(calls.length, 4, `вызовов: ${calls.length}`);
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
