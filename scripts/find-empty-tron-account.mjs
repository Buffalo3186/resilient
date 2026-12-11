// Поиск неактивированного адреса TRON для фикстуры.
//
// Аккаунт, которого нет в сети Nile, узел отдаёт пустым объектом — это
// не ошибка, а нулевой баланс. Чтобы тест проверял именно этот случай,
// нужен адрес, который действительно не активирован: угаданный может
// оказаться занятым.
//
// Скрипт перебирает детерминированно сгенерированные адреса и печатает
// первый пустой. Результат подставьте в TRON_EMPTY_ADDRESS перед записью
// фикстур:
//
//   node scripts/find-empty-tron-account.mjs
//   set TRON_EMPTY_ADDRESS=<адрес>
//   node scripts/record-fixtures.mjs

import { createHash } from "node:crypto";

const TRON_RPC = "https://nile.trongrid.io";
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ATTEMPTS = 12;

/** Кодирует байты в base58. */
function base58Of(bytes) {
  let num = 0n;
  for (const byte of bytes) num = num * 256n + BigInt(byte);
  let out = "";
  while (num > 0n) {
    out = ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  let zeros = 0;
  for (const byte of bytes) {
    if (byte === 0) zeros += 1;
    else break;
  }
  return "1".repeat(zeros) + out;
}

/** Собирает адрес TRON: 21 байт полезной нагрузки плюс контрольная сумма. */
function makeAddress(seed) {
  const payload = new Uint8Array(21);
  payload[0] = 0x41;
  for (let i = 1; i < 21; i += 1) {
    payload[i] = (i * 173 + seed * 61 + 17) & 0xff;
  }
  const first = createHash("sha256").update(Buffer.from(payload)).digest();
  const second = createHash("sha256").update(first).digest();
  const full = new Uint8Array(25);
  full.set(payload, 0);
  full.set(second.subarray(0, 4), 21);
  return base58Of(full);
}

/** Спрашивает у узла состояние аккаунта. */
async function accountOf(address) {
  const response = await fetch(`${TRON_RPC}/wallet/getaccount`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, visible: true }),
  });
  return response.json();
}

console.log("Ищем неактивированный адрес TRON:\n");

for (let seed = 1; seed <= ATTEMPTS; seed += 1) {
  const address = makeAddress(seed);
  try {
    const account = await accountOf(address);
    const empty = Object.keys(account).length === 0;
    console.log(`  ${address}  ${empty ? "ПУСТОЙ" : "активирован"}`);
    if (empty) {
      console.log(`\nПодходящий адрес:\n  ${address}\n`);
      console.log("Запишите фикстуры так:");
      console.log(`  set TRON_EMPTY_ADDRESS=${address}`);
      console.log("  node scripts/record-fixtures.mjs");
      process.exit(0);
    }
  } catch (error) {
    console.log(`  ${address}  ошибка: ${error.message}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
}

console.error(`\nНе нашли пустой адрес за ${ATTEMPTS} попыток. Попробуйте позже.`);
process.exit(1);
