/**
 * Проверка адресов для трёх семейств блокчейнов.
 *
 * Проверка сделана по-настоящему, а не регуляркой «похоже на адрес»:
 *  - **EVM** — 40 hex-символов, а для адресов в смешанном регистре
 *    контролируется сумма EIP-55. Опечатка в регистре будет поймана.
 *  - **Solana** — base58, декодируется ровно в 32 байта.
 *  - **TRON** — base58, 25 байт, первый байт 0x41, двойной SHA-256
 *    контрольной суммы.
 */

import type { AddressCheck } from "./types.ts";

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;

/** Декодирует base58 в массив байт. null — если строка не является base58. */
export function base58Decode(text: string): Uint8Array | null {
  if (typeof text !== "string" || !text.length) return null;

  let num = 0n;
  for (const char of text) {
    const index = B58_ALPHABET.indexOf(char);
    if (index < 0) return null;
    num = num * 58n + BigInt(index);
  }

  const bytes: number[] = [];
  while (num > 0n) {
    bytes.unshift(Number(num % 256n));
    num /= 256n;
  }

  // Ведущие нули кодируются символом '1' и теряются при переводе в число
  let zeros = 0;
  for (const char of text) {
    if (char === "1") zeros += 1;
    else break;
  }

  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...bytes]);
}

/** Кодирует байты в base58. */
export function base58Encode(bytes: Uint8Array | number[]): string {
  const list = Array.from(bytes);
  let num = 0n;
  for (const byte of list) num = num * 256n + BigInt(byte);

  let out = "";
  while (num > 0n) {
    out = B58_ALPHABET[Number(num % 58n)]! + out;
    num /= 58n;
  }

  let zeros = 0;
  for (const byte of list) {
    if (byte === 0) zeros += 1;
    else break;
  }

  return "1".repeat(zeros) + out;
}

/** Байты в hex с префиксом 0x. */
export function bytesToHex(bytes: Uint8Array | number[]): string {
  let out = "0x";
  for (const byte of Array.from(bytes)) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** Hex в массив байт. */
export function hexToBytes(hex: string): Uint8Array {
  const clean = String(hex).replace(/^0x/, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.substr(i * 2, 2), 16);
  }
  return out;
}

/**
 * Проверяет адрес для указанного семейства сети.
 *
 * Для EVM и TRON контрольные суммы считаются встроенной реализацией
 * SHA-256/keccak — внешних зависимостей нет, поэтому пакет ничего
 * не тянет за собой.
 */
export function validateAddress(kind: string, address: string): AddressCheck {
  const value = String(address ?? "").trim();
  if (!value) return { ok: false, reason: "Адрес не указан" };

  if (kind === "evm") return validateEvm(value);
  if (kind === "solana") return validateSolana(value);
  if (kind === "tron") return validateTron(value);
  return { ok: false, reason: `Неизвестное семейство сети: ${kind}` };
}

function validateEvm(value: string): AddressCheck {
  if (!EVM_RE.test(value)) {
    return {
      ok: false,
      reason: /[^0-9a-fA-Fx]/.test(value)
        ? "В адресе Ethereum допустимы только цифры и буквы a–f"
        : "Адрес Ethereum должен состоять из 0x и 40 шестнадцатеричных символов",
    };
  }

  const body = value.slice(2);
  const isMixedCase = body !== body.toLowerCase() && body !== body.toUpperCase();
  if (isMixedCase) {
    const expected = toChecksumAddress(value);
    if (expected !== value) {
      return {
        ok: false,
        reason: `Неверная контрольная сумма адреса (EIP-55). Возможно, правильный вариант: ${expected}`,
      };
    }
  }

  return { ok: true };
}

function validateSolana(value: string): AddressCheck {
  const bytes = base58Decode(value);
  if (!bytes) return { ok: false, reason: "Адрес Solana должен быть в формате base58" };
  if (bytes.length !== 32) {
    return {
      ok: false,
      reason: `Адрес Solana должен содержать ровно 32 байта, получено ${bytes.length}`,
    };
  }
  return { ok: true };
}

function validateTron(value: string): AddressCheck {
  if (!value.startsWith("T")) return { ok: false, reason: "Адрес TRON всегда начинается с буквы T" };

  const bytes = base58Decode(value);
  if (!bytes) return { ok: false, reason: "Адрес TRON должен быть в формате base58" };
  // 21 байт полезной нагрузки плюс 4 байта контрольной суммы
  if (bytes.length !== 25) {
    return { ok: false, reason: `Длина адреса TRON неверна: ожидается 25 байт, получено ${bytes.length}` };
  }
  if (bytes[0] !== 0x41) {
    return { ok: false, reason: "Адрес TRON должен начинаться с байта 0x41" };
  }

  const payload = bytes.slice(0, 21);
  const checksum = doubleSha256(payload);
  for (let i = 0; i < 4; i += 1) {
    if (checksum[i] !== bytes[21 + i]) {
      return { ok: false, reason: "Контрольная сумма адреса TRON не совпадает — проверьте адрес" };
    }
  }

  return { ok: true };
}

/** Переводит hex41-адрес TRON в base58 и обратно. */
export function tronToHex41(base58: string): string | null {
  const bytes = base58Decode(base58);
  if (!bytes || bytes.length < 21) return null;
  return Array.from(bytes.slice(0, 21))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function tronFromHex41(hex: string): string {
  const clean = String(hex).replace(/^0x/, "");
  const payloadHex = clean.slice(0, 42);
  if (payloadHex.length !== 42) return base58Encode(hexToBytes(clean));

  const payload = hexToBytes(payloadHex);
  const checksum = doubleSha256(payload);
  const full = new Uint8Array(25);
  full.set(payload, 0);
  full.set(checksum.slice(0, 4), 21);
  return base58Encode(full);
}

/* ─────────────────────────── Криптография ─────────────────────────── */

/**
 * Keccak-256 — нужен для контрольной суммы EIP-55.
 *
 * Реализация на чистом TypeScript: пакет не должен тянуть зависимости
 * ради одной операции, а WebCrypto keccak не поддерживает вовсе.
 *
 * Состояние — 25 lane'ов по 64 бита, поэтому используем BigInt. С 32-битными
 * половинами легко перепутать порядок слов и разрядность сдвигов, а ошибка
 * проявляется не сразу, а лишь на части адресов: проверка контрольной суммы
 * начинает отвергать правильные адреса. BigInt медленнее, но вызывается
 * один раз на адрес.
 */
export function keccak256(input: Uint8Array | string): Uint8Array {
  const data = typeof input === "string" ? utf8Bytes(input) : input;
  const rate = 136; // 1088 бит — скорость впитывания для keccak-256
  const MASK = (1n << 64n) - 1n;

  const state: bigint[] = new Array<bigint>(25).fill(0n);

  // Дополнение по стандарту Keccak (не SHA-3): 0x01 после данных, 0x80 в конце блока.
  // Оба байта добавляются через XOR: когда данных ровно на блок, они попадают в один байт.
  const padded = new Uint8Array(Math.ceil((data.length + 1) / rate) * rate);
  padded.set(data);
  const tail = padded.length - 1;
  padded[data.length] = (padded[data.length] ?? 0) ^ 0x01;
  padded[tail] = (padded[tail] ?? 0) ^ 0x80;

  // Впитывание: блок по 136 байт разбивается на 17 lane'ов, порядок байт — little-endian
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let lane = 0; lane < rate / 8; lane += 1) {
      let value = 0n;
      for (let byte = 7; byte >= 0; byte -= 1) {
        value = (value << 8n) | BigInt(padded[offset + lane * 8 + byte]!);
      }
      state[lane] = state[lane]! ^ value;
    }
    keccakF1600(state, MASK);
  }

  // Отжим: первые 32 байта состояния
  const out = new Uint8Array(32);
  for (let lane = 0; lane < 4; lane += 1) {
    let value = state[lane]!;
    for (let byte = 0; byte < 8; byte += 1) {
      out[lane * 8 + byte] = Number(value & 0xffn);
      value >>= 8n;
    }
  }
  return out;
}

/** Константы раундов keccak-f[1600], по одной на каждый из 24 раундов. */
const KECCAK_RC: bigint[] = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

/** Смещения ρ для каждого lane в порядке обхода π. */
const KECCAK_ROT: number[] = [
  0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14,
];

/**
 * Перестановка keccak-f[1600]: 24 раунда из пяти шагов θ, ρ, π, χ, ι.
 * Lane с координатами (x, y) лежит в state[x + 5y].
 */
function keccakF1600(state: bigint[], mask: bigint): void {
  const C: bigint[] = new Array<bigint>(5).fill(0n);
  const B: bigint[] = new Array<bigint>(25).fill(0n);

  for (let round = 0; round < 24; round += 1) {
    // θ: чётность каждого столбца складывается с двумя соседними
    for (let x = 0; x < 5; x += 1) {
      C[x] = state[x]! ^ state[x + 5]! ^ state[x + 10]! ^ state[x + 15]! ^ state[x + 20]!;
    }
    for (let x = 0; x < 5; x += 1) {
      const d = C[(x + 4) % 5]! ^ rotl64(C[(x + 1) % 5]!, 1, mask);
      for (let y = 0; y < 5; y += 1) {
        state[x + 5 * y] = state[x + 5 * y]! ^ d;
      }
    }

    // ρ и π: сдвиг каждого lane и перестановка координат
    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        const target = y + 5 * ((2 * x + 3 * y) % 5);
        B[target] = rotl64(state[x + 5 * y]!, KECCAK_ROT[x + 5 * y]!, mask);
      }
    }

    // χ: нелинейное смешивание внутри строк
    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        const value = B[x + 5 * y]! ^ (~B[((x + 1) % 5) + 5 * y]! & B[((x + 2) % 5) + 5 * y]! & mask);
        state[x + 5 * y] = value & mask;
      }
    }

    // ι: добавление константы раунда ломает симметрию
    state[0] = state[0]! ^ KECCAK_RC[round]!;
  }
}

/** Циклический сдвиг 64-битного значения влево. */
function rotl64(value: bigint, shift: number, mask: bigint): bigint {
  if (shift === 0) return value & mask;
  const amount = BigInt(shift);
  return ((value << amount) | (value >> (64n - amount))) & mask;
}

/**
 * Приводит EVM-адрес к контрольной сумме EIP-55.
 * Если адрес записан в нижнем регистре, вернёт его в правильном смешанном.
 */
export function toChecksumAddress(address: string): string {
  const clean = String(address).replace(/^0x/, "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(clean)) return address;

  const hash = keccak256(utf8Bytes(clean));
  let out = "0x";
  for (let i = 0; i < clean.length; i += 1) {
    const char = clean[i]!;
    // Буква становится заглавной, если соответствующий полубайт хеша >= 8
    const nibble = i % 2 === 0 ? hash[i / 2]! >> 4 : hash[(i - 1) / 2]! & 0x0f;
    out += nibble >= 8 ? char.toUpperCase() : char;
  }
  return out;
}

/** Двойной SHA-256 — контрольная сумма адресов TRON. */
function doubleSha256(payload: Uint8Array): Uint8Array {
  const first = sha256(payload);
  return sha256(first);
}

/**
 * SHA-256 на чистом TypeScript.
 * Используется синхронно, поэтому WebCrypto (асинхронный) не подходит.
 */
export function sha256(message: Uint8Array | string): Uint8Array {
  const data = typeof message === "string" ? utf8Bytes(message) : message;

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

  const bitLength = data.length * 8;
  const withPadding = new Uint8Array((((data.length + 8) >> 6) + 1) << 6);
  withPadding.set(data);
  withPadding[data.length] = 0x80;

  // Длина сообщения в битах, big-endian, 8 байт в конце
  const view = new DataView(withPadding.buffer);
  view.setUint32(withPadding.length - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(withPadding.length - 4, bitLength >>> 0, false);

  const w = new Uint32Array(64);

  for (let offset = 0; offset < withPadding.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g; g = f; f = e;
      e = (d + temp1) >>> 0;
      d = c; c = b; b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((value, index) => {
    outView.setUint32(index * 4, value, false);
  });
  return out;
}

function rotr(value: number, shift: number): number {
  return ((value >>> shift) | (value << (32 - shift))) >>> 0;
}

/** Строка в UTF-8 байты. */
export function utf8Bytes(text: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text);
  const out: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(out);
}
