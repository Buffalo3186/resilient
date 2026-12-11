import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  base58Decode,
  base58Encode,
  bytesToHex,
  hexToBytes,
  keccak256,
  sha256,
  toChecksumAddress,
  tronFromHex41,
  tronToHex41,
  validateAddress,
} from "../src/address.ts";

/**
 * Тесты адресов и криптографии.
 *
 * Криптографию проверяем против эталонов: keccak-256 из набора тестов
 * Ethereum, SHA-256 — против встроенного модуля Node. Если реализация
 * разойдётся с эталоном, кошелёк начнёт отклонять правильные адреса
 * или принимать битые — цена ошибки здесь высокая.
 */

/* ─────────────────────────── SHA-256 ─────────────────────────── */

test("sha256 совпадает с эталоном для пустой строки", () => {
  const expected = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  assert.equal(bytesToHex(sha256(new Uint8Array(0))).slice(2), expected);
});

test("sha256 совпадает с эталоном для строки abc", () => {
  const expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(bytesToHex(sha256("abc")).slice(2), expected);
});

test("sha256 совпадает со встроенным модулем на разных длинах", () => {
  // Проверяем границы блоков: 55/56/64 байта — там чаще всего ошибаются с паддингом
  for (const length of [1, 31, 32, 55, 56, 63, 64, 65, 127, 128, 1000]) {
    const data = Uint8Array.from({ length }, (_, i) => (i * 7 + 13) & 0xff);
    const ours = bytesToHex(sha256(data)).slice(2);
    const reference = createHash("sha256").update(Buffer.from(data)).digest("hex");
    assert.equal(ours, reference, `расхождение на длине ${length}`);
  }
});

test("sha256 обрабатывает не-ASCII текст", () => {
  const text = "привет мир 🚀";
  const ours = bytesToHex(sha256(text)).slice(2);
  const reference = createHash("sha256").update(text, "utf8").digest("hex");
  assert.equal(ours, reference);
});

/* ─────────────────────────── keccak-256 ─────────────────────────── */

test("keccak256 совпадает с эталоном для пустой строки", () => {
  const expected = "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470";
  assert.equal(bytesToHex(keccak256(new Uint8Array(0))).slice(2), expected);
});

test("keccak256 совпадает с эталоном для abc", () => {
  const expected = "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45";
  assert.equal(bytesToHex(keccak256("abc")).slice(2), expected);
});

test("keccak256 отличается от sha256", () => {
  // Частая ошибка — перепутать keccak-256 с sha3-256 или sha-256
  const keccak = bytesToHex(keccak256("test")).slice(2);
  const sha = bytesToHex(sha256("test")).slice(2);
  assert.notEqual(keccak, sha);
  assert.equal(keccak, "9c22ff5f21f0b81b113e63f7db6da94fedef11b2119b4088b89664fb9a3cb658");
});

/* ─────────────────────────── EIP-55 ─────────────────────────── */

test("контрольная сумма EIP-55 для известных адресов", () => {
  const cases: Array<[string, string]> = [
    ["0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed"],
    ["0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359", "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359"],
    ["0xdbf03b407c01e7cd3cbea99509d93f8dddc8c6fb", "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB"],
    ["0xd1220a0cf47c7b9be7a2e6ba89f429762e7b9adb", "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb"],
  ];

  for (const [lower, checksummed] of cases) {
    assert.equal(toChecksumAddress(lower), checksummed, `адрес ${lower}`);
  }
});

test("валидный адрес с верной контрольной суммой принимается", () => {
  assert.equal(validateAddress("evm", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed").ok, true);
});

test("адрес с одной изменённой буквой регистра отклоняется", () => {
  // Меняем регистр одной буквы — контрольная сумма ломается
  const broken = "0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
  const result = validateAddress("evm", broken);
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /контрольная сумма/i);
});

test("адрес в нижнем регистре принимается без проверки суммы", () => {
  // Стандарт разрешает адреса без контрольной суммы
  assert.equal(validateAddress("evm", "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed").ok, true);
});

test("адрес в верхнем регистре принимается", () => {
  assert.equal(validateAddress("evm", "0x5AAEB6053F3E94C9B9A09F33669435E7EF1BEAED").ok, true);
});

/* ─────────────────────────── EVM: отклонения ─────────────────────────── */

test("EVM: неверная длина отклоняется", () => {
  assert.equal(validateAddress("evm", "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beae").ok, false);
  assert.equal(validateAddress("evm", "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaedd").ok, false);
});

test("EVM: адрес без префикса отклоняется", () => {
  const result = validateAddress("evm", "5aaeb6053f3e94c9b9a09f33669435e7ef1beaed");
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /0x/);
});

test("EVM: недопустимые символы объясняются понятно", () => {
  const result = validateAddress("evm", "0xZZZZb6053f3e94c9b9a09f33669435e7ef1beaed");
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /a–f/);
});

test("EVM: адрес Solana не проходит", () => {
  assert.equal(validateAddress("evm", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL").ok, false);
});

/* ─────────────────────────── Solana ─────────────────────────── */

test("Solana: валидные адреса принимаются", () => {
  const valid = [
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    "11111111111111111111111111111111",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "So11111111111111111111111111111111111111112",
  ];
  for (const address of valid) {
    assert.equal(validateAddress("solana", address).ok, true, `адрес ${address}`);
  }
});

test("Solana: EVM-адрес отклоняется с понятной причиной", () => {
  const result = validateAddress("solana", "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed");
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /base58/);
});

test("Solana: неверная длина отклоняется", () => {
  // Адрес Solana — ровно 32 байта. Из-за особенностей base58 корректная
  // строка бывает и 43, и 44 символа, поэтому проверять надо длину в байтах,
  // а не число символов.
  const tooShort = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8k";
  const result = validateAddress("solana", tooShort);
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /32 байт/);

  // Слишком длинная строка
  const tooLong = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knLxyz";
  assert.equal(validateAddress("solana", tooLong).ok, false);
});

test("Solana: адреса разной длины в символах, но верные в байтах", () => {
  // Оба адреса декодируются в 32 байта, хотя символов разное количество
  for (const address of [
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8kn",
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  ]) {
    const bytes = base58Decode(address);
    assert.equal(bytes?.length, 32, `${address} должен давать 32 байта`);
    assert.equal(validateAddress("solana", address).ok, true);
  }
});

test("Solana: мусор отклоняется", () => {
  assert.equal(validateAddress("solana", "not-an-address").ok, false);
  // Символы 0, O, I, l отсутствуют в алфавите base58
  assert.equal(validateAddress("solana", "0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl").ok, false);
});

/* ─────────────────────────── TRON ─────────────────────────── */

test("TRON: валидный адрес принимается", () => {
  assert.equal(validateAddress("tron", "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL").ok, true);
});

test("TRON: адрес без буквы T отклоняется", () => {
  const result = validateAddress("tron", "ANPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL");
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /T/);
});

test("TRON: испорченная контрольная сумма отклоняется", () => {
  // Меняем последний символ — сумма перестаёт сходиться
  const result = validateAddress("tron", "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeM");
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /сумма/i);
});

test("TRON: EVM-адрес отклоняется", () => {
  assert.equal(validateAddress("tron", "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed").ok, false);
});

test("TRON: конвертация hex41 и base58 обратима", () => {
  const base58 = "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL";
  const hex41 = tronToHex41(base58);
  assert.equal(hex41, "418840e6c55b9ada326d211d818c34a994aeced808");
  assert.equal(tronFromHex41(hex41!), base58, "обратное преобразование должно вернуть исходный адрес");
});

test("TRON: конвертация работает для другого адреса", () => {
  const base58 = "TWggRBGSVxeFwvVyq9EM6qMeuGEjsY1rQf";
  const hex41 = tronToHex41(base58);
  assert.ok(hex41);
  assert.equal(tronFromHex41(hex41), base58);
});

/* ─────────────────────────── base58 ─────────────────────────── */

test("base58: обратимость на разных данных", () => {
  const cases = [
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    "11111111111111111111111111111111",
    "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL",
  ];
  for (const text of cases) {
    const bytes = base58Decode(text);
    assert.ok(bytes, `должно декодироваться: ${text}`);
    assert.equal(base58Encode(bytes), text, `обратно в текст: ${text}`);
  }
});

test("base58: ведущие нули сохраняются", () => {
  // Адрес System Program — 32 нулевых байта, кодируется 32 единицами.
  // Наивная реализация через число потеряет их и вернёт пустую строку.
  const zeros = new Uint8Array(32);
  const encoded = base58Encode(zeros);
  assert.equal(encoded, "1".repeat(32));

  const decoded = base58Decode(encoded);
  assert.equal(decoded?.length, 32);
  assert.ok(decoded!.every((byte) => byte === 0), "все байты должны быть нулями");
});

test("base58: недопустимые символы дают null", () => {
  assert.equal(base58Decode("0OIl"), null);
  assert.equal(base58Decode(""), null);
});

/* ─────────────────────────── Прочее ─────────────────────────── */

test("hex и байты обратимы", () => {
  const bytes = Uint8Array.from([0, 1, 15, 16, 127, 128, 255]);
  assert.equal(bytesToHex(bytes), "0x00010f107f80ff");
  assert.deepEqual(Array.from(hexToBytes("0x00010f107f80ff")), Array.from(bytes));
});

test("пустой адрес отклоняется с понятной причиной", () => {
  for (const kind of ["evm", "solana", "tron"]) {
    const result = validateAddress(kind, "");
    assert.equal(result.ok, false);
    assert.match(result.reason ?? "", /не указан/i);
  }
});

test("неизвестное семейство сети отклоняется", () => {
  const result = validateAddress("bitcoin", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa");
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /семейство/i);
});
