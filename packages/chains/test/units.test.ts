import { test } from "node:test";
import assert from "node:assert/strict";

import {
  addUnits,
  compareUnits,
  formatUnits,
  fromHexQuantity,
  parseUnits,
  toBigInt,
  toHexQuantity,
} from "../src/units.ts";

/**
 * Тесты работы с суммами.
 *
 * Главное, что здесь проверяется — точность. Балансы в wei не помещаются
 * в double, и наивное `Number(x) / 1e18` теряет младшие разряды. Для
 * кошелька это означает неверно показанный баланс и неверную сумму перевода.
 */

test("formatUnits: обычные значения", () => {
  assert.equal(formatUnits("1000000000000000000", 18), "1");
  assert.equal(formatUnits("1500000000000000000", 18), "1.5");
  assert.equal(formatUnits("1", 18), "0.000000000000000001");
  assert.equal(formatUnits("9460612963", 6), "9460.612963");
  assert.equal(formatUnits("0", 18), "0");
});

test("formatUnits: убирает хвостовые нули", () => {
  assert.equal(formatUnits("1500000", 6), "1.5");
  assert.equal(formatUnits("1000000", 6), "1");
});

test("formatUnits: сохраняет точность больших чисел", () => {
  // 63.58617952737018547 ETH — это значение не влезает в double без потерь.
  // Наивная реализация вернула бы ...1855 или подобное.
  const wei = "63586179527370185470";
  assert.equal(formatUnits(wei, 18), "63.58617952737018547");

  const huge = "123456789012345678901234567890";
  assert.equal(formatUnits(huge, 18), "123456789012.34567890123456789");
});

test("formatUnits: отрицательные значения", () => {
  assert.equal(formatUnits("-1500000000000000000", 18), "-1.5");
});

test("formatUnits: мусор на входе даёт ноль, а не исключение", () => {
  // Интерфейс не должен падать из-за неожиданного ответа узла
  assert.equal(formatUnits("не число", 18), "0");
  assert.equal(formatUnits("", 18), "0");
});

test("parseUnits: обычные значения", () => {
  assert.equal(parseUnits("1", 18), 1000000000000000000n);
  assert.equal(parseUnits("0.05", 18), 50000000000000000n);
  assert.equal(parseUnits("9460.612963", 6), 9460612963n);
  assert.equal(parseUnits("0", 18), 0n);
});

test("parseUnits: принимает запятую как разделитель", () => {
  assert.equal(parseUnits("1,5", 18), 1500000000000000000n);
  assert.equal(parseUnits("0,05", 6), 50000n);
});

test("parseUnits: обратим с formatUnits", () => {
  const cases: Array<[string, number]> = [
    ["1.5", 18],
    ["0.000000000000000001", 18],
    ["9460.612963", 6],
    ["63.58617952737018547", 18],
  ];
  for (const [text, decimals] of cases) {
    const parsed = parseUnits(text, decimals);
    assert.equal(formatUnits(parsed, decimals), text, `обратимость для ${text}`);
  }
});

test("parseUnits: отвергает лишние знаки после запятой", () => {
  assert.throws(
    () => parseUnits("1.1234567", 6),
    (error: unknown) => error instanceof Error && /знаков после запятой/.test(error.message),
  );
});

test("parseUnits: отвергает мусор с понятным текстом", () => {
  for (const bad of ["", "abc", "1.2.3", "--5"]) {
    assert.throws(() => parseUnits(bad, 18), Error, `должно бросать на «${bad}»`);
  }
});

test("parseUnits: отрицательные значения", () => {
  assert.equal(parseUnits("-1.5", 18), -1500000000000000000n);
});

test("hex-количества обратимы", () => {
  assert.equal(toHexQuantity(255), "0xff");
  assert.equal(toHexQuantity(0), "0x0");
  assert.equal(toHexQuantity(1000000000000000000n), "0xde0b6b3a7640000");
  assert.equal(fromHexQuantity("0xde0b6b3a7640000"), 1000000000000000000n);
});

test("fromHexQuantity отвергает не-hex", () => {
  assert.throws(() => fromHexQuantity("12345"), Error);
  assert.throws(() => fromHexQuantity("0xZZ"), Error);
});

test("compareUnits определяет достаточность средств", () => {
  // Типичная проверка перед отправкой: хватает ли баланса на сумму с комиссией
  const balance = parseUnits("1.5", 18);
  const amount = parseUnits("1.0", 18);
  const fee = parseUnits("0.00042", 18);

  assert.equal(compareUnits(balance, addUnits(amount, fee)), 1, "средств достаточно");
  assert.equal(compareUnits(amount, balance), -1, "сумма меньше баланса");

  const tooMuch = parseUnits("2", 18);
  assert.equal(compareUnits(balance, tooMuch), -1, "средств не хватает");
});

test("toBigInt понимает разные входы", () => {
  assert.equal(toBigInt("42"), 42n);
  assert.equal(toBigInt(42), 42n);
  assert.equal(toBigInt(42n), 42n);
  assert.throws(() => toBigInt("4.2"), Error);
  assert.throws(() => toBigInt(Number.NaN), Error);
});

test("точность на границе double", () => {
  // 2^53 + 1 не представимо в double: число округляется до 2^53.
  // Наша реализация работает на BigInt и значение сохраняет.
  const beyondDouble = "9007199254740993";
  assert.equal(toBigInt(beyondDouble), 9007199254740993n);
  assert.equal(Number(beyondDouble), 9007199254740992, "double действительно теряет точность");
  assert.equal(formatUnits(beyondDouble, 0), "9007199254740993");
});
