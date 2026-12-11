// Проверка собранных пакетов на РЕАЛЬНЫХ тестнетах.
// Это главное доказательство: библиотека не просто компилируется,
// она действительно читает данные из блокчейнов.

import { ChainClient, TESTNETS, formatUnits, validateAddress } from "../packages/chains/dist/index.js";
import { TransportError } from "../packages/rpc/dist/index.js";

const ADDRESSES = {
  sepolia: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  solana: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  tron: "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL",
};

let passed = 0;
let failed = 0;

function check(name, ok, info = "") {
  if (ok) {
    passed += 1;
    console.log(`  OK   ${name}${info ? " :: " + info : ""}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${info ? " :: " + info : ""}`);
  }
}

const client = new ChainClient();

console.log("═══════ 1. ПРОВЕРКА АДРЕСОВ ИЗ ПАКЕТА ═══════");
const cases = [
  ["evm", ADDRESSES.sepolia, true, "валидный EVM"],
  ["evm", "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96046", false, "битая EIP-55 сумма"],
  ["evm", "0xzzz", false, "не hex"],
  ["solana", ADDRESSES.solana, true, "валидный Solana"],
  ["solana", "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", false, "EVM в Solana"],
  ["tron", ADDRESSES.tron, true, "валидный TRON"],
  ["tron", "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeM", false, "битая сумма TRON"],
];
let addrOk = 0;
for (const [kind, address, expected, label] of cases) {
  const result = validateAddress(kind, address);
  const ok = result.ok === expected;
  if (ok) addrOk += 1;
  check(label, ok, `ok=${result.ok}${result.reason ? " · " + result.reason : ""}`);
}
console.log(`  ── итого ${addrOk}/${cases.length}\n`);

console.log("═══════ 2. ЖИВЫЕ БАЛАНСЫ ПО ТРЁМ СЕТЯМ ═══════");
const started = Date.now();
const { portfolios, errors } = await client.portfolios(TESTNETS, ADDRESSES);
const elapsed = Date.now() - started;

check("все три сети ответили", errors.length === 0, `ошибок: ${errors.length}`);
console.log(`  время: ${elapsed} мс, HTTP-запросов: ${client.stats().requests}\n`);

for (const portfolio of portfolios) {
  console.log(`  ${portfolio.chain.name} (${portfolio.chain.badge})`);
  for (const asset of portfolio.assets) {
    const value = asset.isNative ? "нативный" : "токен";
    console.log(`      ${asset.symbol.padEnd(6)} ${asset.formatted.padStart(24)}  ${asset.name} [${value}]`);
  }
  const fee = portfolio.fee ? `${portfolio.fee.costFormatted} ${portfolio.fee.symbol}` : "нет данных";
  console.log(`      комиссия: ${fee}`);
  if (portfolio.failures.length) {
    console.log(`      не загрузилось: ${portfolio.failures.map((f) => f.what).join(", ")}`);
  }
  console.log();
}

check("Sepolia: нативный баланс получен", portfolios.some((p) => p.chainId === "sepolia" && p.assets.some((a) => a.isNative && BigInt(a.raw) > 0n)));
check("Sepolia: токены прочитаны", portfolios.some((p) => p.chainId === "sepolia" && p.assets.filter((a) => !a.isNative).length >= 3));
check("Solana: баланс получен", portfolios.some((p) => p.chainId === "solana" && p.assets.some((a) => a.isNative && BigInt(a.raw) > 0n)));
check("TRON: баланс получен", portfolios.some((p) => p.chainId === "tron" && p.assets.some((a) => a.isNative && BigInt(a.raw) > 0n)));
check("TRON: TRC-20 USDT прочитан", portfolios.some((p) => p.chainId === "tron" && p.assets.some((a) => a.symbol === "USDT")));
check("комиссии получены для всех сетей", portfolios.every((p) => p.fee !== null));

console.log("\n═══════ 3. ЖИВАЯ ИСТОРИЯ ОПЕРАЦИЙ ═══════");
for (const chain of TESTNETS) {
  try {
    const t0 = Date.now();
    const items = await client.history(chain, ADDRESSES[chain.id], 5);
    console.log(`  ${chain.name}: ${items.length} записей за ${Date.now() - t0} мс`);
    for (const item of items.slice(0, 3)) {
      const when = item.timestamp ? new Date(item.timestamp).toISOString().slice(0, 16) : "—";
      console.log(`      ${item.direction === "in" ? "←" : "→"} ${item.formatted.slice(0, 16).padStart(16)} ${item.symbol.padEnd(5)} ${item.status.padEnd(10)} ${when}`);
    }
    check(`${chain.name}: история загружена`, items.length > 0, `${items.length} записей`);
    check(`${chain.name}: у записей есть хеш и ссылка`, items.every((i) => i.hash && i.explorer.startsWith("http")));
  } catch (error) {
    check(`${chain.name}: история загружена`, false, TransportError.is(error) ? `${error.kind}: ${error.message}` : String(error));
  }
}

console.log("\n═══════ 4. ОБРАБОТКА ОШИБОК НА ЖИВОЙ СЕТИ ═══════");
try {
  await client.portfolio(
    { ...TESTNETS[0], rpc: ["https://nonexistent-node-xyz-12345.invalid"] },
    ADDRESSES.sepolia,
  );
  check("недоступный узел даёт ошибку", false, "запрос неожиданно прошёл");
} catch (error) {
  check("недоступный узел даёт ошибку", TransportError.is(error), TransportError.is(error) ? error.kind : String(error));
  if (TransportError.is(error)) {
    console.log(`       вид: ${error.kind}`);
    console.log(`       текст: ${error.message}`);
    console.log(`       подсказка: ${error.hint}`);
  }
}

console.log("\n═══════ 5. СТАТИСТИКА ТРАНСПОРТА ═══════");
const stats = client.stats();
console.log(`  запросов: ${stats.requests}, успешных: ${stats.succeeded}, сбоев: ${stats.failed}`);
console.log(`  в очереди ждали: ${stats.throttled}`);
check("счётчики ведутся", stats.requests > 0 && stats.succeeded > 0);
check("сбоев не больше одного", stats.failed <= 1, `сбоев: ${stats.failed}`);

console.log(`\n═══════ ИТОГО: пройдено ${passed}, провалено ${failed} ═══════`);
process.exit(failed ? 1 : 0);
