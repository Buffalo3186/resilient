// Запись ответов узлов в фикстуры для тестов адаптеров.
//
// Тесты должны проверять разбор НАСТОЯЩИХ ответов, а не выдуманных:
// у TRON поля приходят в base58, у Solana балансы лежат в preBalances
// по индексу аккаунта, а Blockscout отдаёт дату строкой. Придумать это
// вручную — значит проверить собственные фантазии.
//
// Запуск: node scripts/record-fixtures.mjs
// Нужна сеть. Результат пишется в packages/chains/test/fixtures/.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");
const fixturesDir = join(root, "packages", "chains", "test", "fixtures");

const ADDRESSES = {
  sepolia: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  solana: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  tron: "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL",
};

const SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";
const SOLANA_RPC = "https://api.devnet.solana.com";
const TRON_RPC = "https://nile.trongrid.io";
const BLOCKSCOUT = "https://eth-sepolia.blockscout.com/api/v2";

const USDC_SEPOLIA = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const LINK_SEPOLIA = "0x779877A7B0D9E8603169DdbD7836e478b4624789";
const WETH_SEPOLIA = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14";
const USDT_TRON = "TXLAQ63Xg1NAzckPwKHvzw7CSEmLMEqcdj";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

const pad = (address) => address.replace(/^0x/, "").toLowerCase().padStart(64, "0");

/** Кодирует байты в base58 — нужен для генерации адреса Solana. */
function base58Of(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let num = 0n;
  for (const byte of bytes) num = num * 256n + BigInt(byte);
  let out = "";
  while (num > 0n) {
    out = alphabet[Number(num % 58n)] + out;
    num /= 58n;
  }
  let zeros = 0;
  for (const byte of bytes) {
    if (byte === 0) zeros += 1;
    else break;
  }
  return "1".repeat(zeros) + out;
}

/**
 * Запрос с повтором.
 *
 * Публичные узлы иногда сбрасывают соединение (ECONNRESET) — скрипт
 * не должен падать из-за одного неудачного запроса, иначе фикстуры
 * придётся записывать по нескольку раз.
 */
async function withRetry(label, fn, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        const delay = 700 * attempt;
        console.log(`  ${label}: сбой (${error.message}), повтор через ${delay} мс`);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw new Error(`${label}: не удалось после ${attempts} попыток — ${lastError?.message}`);
}

async function post(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.json();
}

async function get(url) {
  const response = await fetch(url);
  return response.json();
}

function save(name, data) {
  const file = join(fixturesDir, `${name}.json`);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  const size = (JSON.stringify(data).length / 1024).toFixed(1);
  console.log(`  ${name}.json (${size} КБ)`);
}

mkdirSync(fixturesDir, { recursive: true });
console.log("Записываем ответы узлов:\n");

/* ─────────────── Sepolia: пакетный запрос портфеля ─────────────── */

console.log("Sepolia");
const sepoliaCalls = [
  { jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [ADDRESSES.sepolia, "latest"] },
  { jsonrpc: "2.0", id: 2, method: "eth_gasPrice", params: [] },
  { jsonrpc: "2.0", id: 3, method: "eth_blockNumber", params: [] },
  {
    jsonrpc: "2.0", id: 4, method: "eth_call",
    params: [{ to: USDC_SEPOLIA, data: `0x70a08231${pad(ADDRESSES.sepolia)}` }, "latest"],
  },
  {
    jsonrpc: "2.0", id: 5, method: "eth_call",
    params: [{ to: LINK_SEPOLIA, data: `0x70a08231${pad(ADDRESSES.sepolia)}` }, "latest"],
  },
  {
    jsonrpc: "2.0", id: 6, method: "eth_call",
    params: [{ to: WETH_SEPOLIA, data: `0x70a08231${pad(ADDRESSES.sepolia)}` }, "latest"],
  },
];
save("sepolia-portfolio", await withRetry("sepolia-portfolio", () => post(SEPOLIA_RPC, sepoliaCalls)));

// Метаданные токена: decimals и symbol
save("sepolia-token-meta", await withRetry("sepolia-token-meta", () => post(SEPOLIA_RPC, [
  { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: USDC_SEPOLIA, data: "0x313ce567" }, "latest"] },
  { jsonrpc: "2.0", id: 2, method: "eth_call", params: [{ to: USDC_SEPOLIA, data: "0x95d89b41" }, "latest"] },
])));

// Ответы на ошибки: несуществующий контракт и неверный адрес.
// Складываем в один файл — тестам нужны оба случая рядом.
save("sepolia-errors", await withRetry("sepolia-errors", () => post(SEPOLIA_RPC, [
  { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: "0x0000000000000000000000000000000000000000", data: `0x70a08231${pad(ADDRESSES.sepolia)}` }, "latest"] },
  { jsonrpc: "2.0", id: 2, method: "eth_getBalance", params: ["0xzzz", "latest"] },
])));

save("sepolia-history", await withRetry("sepolia-history", () => get(`${BLOCKSCOUT}/addresses/${ADDRESSES.sepolia}/transactions`)));

/* ─────────────── Solana: портфель ─────────────── */

console.log("\nSolana");
save("solana-portfolio", await withRetry("solana-portfolio", () => post(SOLANA_RPC, [
  { jsonrpc: "2.0", id: 1, method: "getBalance", params: [ADDRESSES.solana] },
  {
    jsonrpc: "2.0", id: 2, method: "getTokenAccountsByOwner",
    params: [ADDRESSES.solana, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }],
  },
  { jsonrpc: "2.0", id: 3, method: "getLatestBlockhash", params: [{ commitment: "finalized" }] },
  { jsonrpc: "2.0", id: 4, method: "getEpochInfo", params: [] },
  { jsonrpc: "2.0", id: 5, method: "getRecentPrioritizationFees", params: [] },
])));

const signatures = await post(SOLANA_RPC, {
  jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: [ADDRESSES.solana, { limit: 3 }],
});
save("solana-signatures", signatures);

// Детали первой транзакции — там лежат preBalances и postBalances
const firstSignature = signatures.result?.[0]?.signature;
if (firstSignature) {
  save("solana-transaction", await withRetry("solana-transaction", () => post(SOLANA_RPC, {
    jsonrpc: "2.0", id: 1, method: "getTransaction",
    params: [firstSignature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }],
  })));
}

// Пустой аккаунт: баланс 0, токенов нет — это не ошибка.
// Адрес генерируем детерминированно и проверяем, что он действительно пуст:
// взять первый попавшийся нельзя, он может оказаться активированным.
const SOLANA_EMPTY = base58Of(
  Uint8Array.from({ length: 32 }, (_, i) => (i * 137 + 41) & 0xff),
);
const emptyCheck = await post(SOLANA_RPC, {
  jsonrpc: "2.0", id: 1, method: "getBalance", params: [SOLANA_EMPTY],
});
if (emptyCheck.result?.value === 0) {
  save("solana-truly-empty", {
    address: SOLANA_EMPTY,
    responses: await post(SOLANA_RPC, [
      { jsonrpc: "2.0", id: 1, method: "getBalance", params: [SOLANA_EMPTY] },
      {
        jsonrpc: "2.0", id: 2, method: "getTokenAccountsByOwner",
        params: [SOLANA_EMPTY, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }],
      },
    ]),
  });
} else {
  console.log("  solana-truly-empty: адрес не пуст, пропускаем");
}

/* ─────────────── TRON: портфель ─────────────── */

console.log("\nTRON");
const tronOwnerHex = "418840e6c55b9ada326d211d818c34a994aeced808";
save("tron-account", await withRetry("tron-account", () => post(`${TRON_RPC}/wallet/getaccount`, {
  address: ADDRESSES.tron, visible: true,
})));

save("tron-usdt", await withRetry("tron-usdt", () => post(`${TRON_RPC}/wallet/triggerconstantcontract`, {
  owner_address: ADDRESSES.tron,
  contract_address: USDT_TRON,
  function_selector: "balanceOf(address)",
  parameter: tronOwnerHex.replace(/^41/, "").padStart(64, "0"),
  visible: true,
})));

// Неактивированный аккаунт: узел отвечает пустым объектом.
//
// Адрес берём из переменной окружения и проверяем его перед записью.
// Так надёжнее, чем искать в сети: угаданный адрес может оказаться
// активированным, и тогда тест на «пустой аккаунт» будет проверять не то.
//
// Найти подходящий адрес можно так:
//   node scripts/find-empty-tron-account.mjs
//   set TRON_EMPTY_ADDRESS=TYurG8FddYUwY3GjtxAce1agYR2WXjNjMG
const tronEmptyAddress = process.env.TRON_EMPTY_ADDRESS;
if (tronEmptyAddress) {
  const account = await withRetry("tron-unactivated", () =>
    post(`${TRON_RPC}/wallet/getaccount`, { address: tronEmptyAddress, visible: true }),
  );
  if (Object.keys(account).length === 0) {
    save("tron-unactivated", { address: tronEmptyAddress, response: account });
  } else {
    console.log("  tron-unactivated: адрес активирован, пропускаем");
  }
} else {
  console.log("  tron-unactivated: пропускаем (не задан TRON_EMPTY_ADDRESS)");
}

// Контракт, которого нет в сети: пустой constant_result
save("tron-bad-contract", await withRetry("tron-bad-contract", () => post(`${TRON_RPC}/wallet/triggerconstantcontract`, {
  owner_address: ADDRESSES.tron,
  contract_address: "TWggRBGSVxeFwvVyq9EM6qMeuGEjsY1rQf",
  function_selector: "balanceOf(address)",
  parameter: tronOwnerHex.replace(/^41/, "").padStart(64, "0"),
  visible: true,
})));

save("tron-history", await withRetry("tron-history", () => get(`${TRON_RPC}/v1/accounts/${ADDRESSES.tron}/transactions?limit=5`)));

console.log(`\n✓ Фикстуры записаны в ${fixturesDir}`);
