/**
 * Приведение чисел к человекочитаемому виду и обратно.
 *
 * Работаем со строками, а не с number: балансы в wei не помещаются в
 * двойную точность (2^53), и `Number(balance) / 1e18` для крупных сумм
 * даёт ошибку в единицах младших разрядов. Для кошелька это недопустимо,
 * поэтому все вычисления — на BigInt, а наружу отдаём строки.
 */

/**
 * Делит сумму на 10^decimals, сохраняя точность.
 *
 * @param value    сумма в минимальных единицах: строка, число или BigInt
 * @param decimals знаков после запятой
 */
export function formatUnits(value: string | number | bigint, decimals: number): string {
  let amount: bigint;
  try {
    amount = toBigInt(value);
  } catch {
    return "0";
  }

  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  const base = 10n ** BigInt(decimals);
  const whole = absolute / base;
  const fraction = absolute % base;

  // Убираем хвостовые нули: 1.500000 -> 1.5
  const fractionText = fraction.toString().padStart(decimals, "0").replace(/0+$/, "");
  const sign = negative ? "-" : "";
  return fractionText ? `${sign}${whole}.${fractionText}` : `${sign}${whole}`;
}

/**
 * Умножает сумму на 10^decimals.
 * Понимает и точку, и запятую: пользователь вводит по-разному.
 *
 * @throws Error если строка не является числом или знаков больше, чем decimals
 */
export function parseUnits(text: string | number, decimals: number): bigint {
  const clean = String(text).trim().replace(",", ".").replace(/\s/g, "");
  if (clean === "" || clean === "." || !/^-?\d*\.?\d*$/.test(clean)) {
    throw new Error(`Некорректная сумма: «${text}»`);
  }

  const negative = clean.startsWith("-");
  const unsigned = negative ? clean.slice(1) : clean;
  const [wholePart = "0", fractionPart = ""] = unsigned.split(".");

  if (fractionPart.length > decimals) {
    throw new Error(`Слишком много знаков после запятой: допустимо ${decimals}`);
  }

  const padded = fractionPart.padEnd(decimals, "0");
  const result = BigInt(wholePart || "0") * 10n ** BigInt(decimals) + BigInt(padded || "0");
  return negative ? -result : result;
}

/** Приводит значение к BigInt, понимая строки, числа и bigint. */
export function toBigInt(value: string | number | bigint): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Не число: ${value}`);
    return BigInt(Math.trunc(value));
  }
  const clean = String(value).trim();
  if (!/^-?\d+$/.test(clean)) throw new Error(`Не целое число: «${value}»`);
  return BigInt(clean);
}

/** Число в hex-строку с префиксом 0x — формат количеств в JSON-RPC. */
export function toHexQuantity(value: string | number | bigint): string {
  return `0x${toBigInt(value).toString(16)}`;
}

/** Разбирает hex-количество из JSON-RPC. */
export function fromHexQuantity(hex: string): bigint {
  const clean = String(hex).trim();
  if (!/^0x[0-9a-fA-F]+$/.test(clean)) throw new Error(`Не hex-количество: «${hex}»`);
  return BigInt(clean);
}

/**
 * Сравнивает два значения в минимальных единицах.
 * Возвращает -1, 0 или 1. Нужна для проверок вида «хватает ли средств».
 */
export function compareUnits(a: string | number | bigint, b: string | number | bigint): number {
  const left = toBigInt(a);
  const right = toBigInt(b);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** Складывает значения в минимальных единицах. */
export function addUnits(a: string | number | bigint, b: string | number | bigint): bigint {
  return toBigInt(a) + toBigInt(b);
}
