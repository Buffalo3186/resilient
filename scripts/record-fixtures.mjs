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
save("sepolia-portfolio", await post(SEPOLIA_RPC, sepoliaCalls));

// Метаданные токена: decimals и symbol
save("sepolia-token-meta", await post(SEPOLIA_RPC, [
  { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: USDC_SEPOLIA, data: "0x313ce567" }, "latest"] },
  { jsonrpc: "2.0", id: 2, method: "eth_call", params: [{ to: USDC_SEPOLIA, data: "0x95d89b41" }, "latest"] },
]));

// Ответы на ошибки: несуществующий контракт и неверный адрес
save("sepolia-errors", await post(SEPOLIA_RPC, [
  { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: "0x0000000000000000000000000000000000000000", data: `0x70a08231${pad(ADDRESSES.sepolia)}` }, "latest"] },
  { jsonrpc: "2.0", id: 2, method: "eth_getBalance", params: ["0xzzz", "latest"] },
]));

save("sepolia-history", await get(`${BLOCKSCOUT}/addresses/${ADDRESSES.sepolia}/transactions`));

/* ─────────────── Solana: портфель ─────────────── */

console.log("\nSolana");
save("solana-portfolio", await post(SOLANA_RPC, [
  { jsonrpc: "2.0", id: 1, method: "getBalance", params: [ADDRESSES.solana] },
  {
    jsonrpc: "2.0", id: 2, method: "getTokenAccountsByOwner",
    params: [ADDRESSES.solana, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }],
  },
  { jsonrpc: "2.0", id: 3, method: "getLatestBlockhash", params: [{ commitment: "finalized" }] },
  { jsonrpc: "2.0", id: 4, method: "getEpochInfo", params: [] },
  { jsonrpc: "2.0", id: 5, method: "getRecentPrioritizationFees", params: [] },
]));

const signatures = await post(SOLANA_RPC, {
  jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: [ADDRESSES.solana, { limit: 3 }],
});
save("solana-signatures", signatures);

// Детали первой транзакции — там лежат preBalances и postBalances
const firstSignature = signatures.result?.[0]?.signature;
if (firstSignature) {
  save("solana-transaction", await post(SOLANA_RPC, {
    jsonrpc: "2.0", id: 1, method: "getTransaction",
    params: [firstSignature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }],
  }));
}

// Пустой аккаунт: баланс 0, токенов нет — это не ошибка
save("solana-empty-account", await post(SOLANA_RPC, [
  { jsonrpc: "2.0", id: 1, method: "getBalance", params: ["BPFLoaderUpgradeab1e11111111111111111111111"] },
  {
    jsonrpc: "2.0", id: 2, method: "getTokenAccountsByOwner",
    params: ["BPFLoaderUpgradeab1e11111111111111111111111", { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }],
  },
]));

/* ─────────────── TRON: портфель ─────────────── */

console.log("\nTRON");
const tronOwnerHex = "418840e6c55b9ada326d211d818c34a994aeced808";
save("tron-account", await post(`${TRON_RPC}/wallet/getaccount`, {
  address: ADDRESSES.tron, visible: true,
}));

save("tron-usdt", await post(`${TRON_RPC}/wallet/triggerconstantcontract`, {
  owner_address: ADDRESSES.tron,
  contract_address: USDT_TRON,
  function_selector: "balanceOf(address)",
  parameter: tronOwnerHex.replace(/^41/, "").padStart(64, "0"),
  visible: true,
}));

// Неактивированный аккаунт: пустой объект вместо ошибки
save("tron-empty-account", await post(`${TRON_RPC}/wallet/getaccount`, {
  address: "TWggRBGSVxeFwvVyq9EM6qMeuGEjsY1rQf", visible: true,
}));

// Контракт, которого нет в сети: пустой constant_result
save("tron-bad-contract", await post(`${TRON_RPC}/wallet/triggerconstantcontract`, {
  owner_address: ADDRESSES.tron,
  contract_address: "TWggRBGSVxeFwvVyq9EM6qMeuGEjsY1rQf",
  function_selector: "balanceOf(address)",
  parameter: tronOwnerHex.replace(/^41/, "").padStart(64, "0"),
  visible: true,
}));

save("tron-history", await get(`${TRON_RPC}/v1/accounts/${ADDRESSES.tron}/transactions?limit=5`));

console.log(`\n✓ Фикстуры записаны в ${fixturesDir}`);
