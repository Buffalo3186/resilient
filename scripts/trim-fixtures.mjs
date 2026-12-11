// Обрезка больших фикстур до разумного размера.
//
// Некоторые ответы узлов избыточны: Blockscout отдаёт 488 КБ истории
// на адрес, а нам для теста разбора хватает первых записей. Большие
// файлы замедляют тесты и засоряют репозиторий.
//
// Запуск: node scripts/trim-fixtures.mjs

import { readFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const fixturesDir = resolve(scriptDir, "..", "packages", "chains", "test", "fixtures");

/** Оставляет первые N элементов массива, сохраняя структуру ответа. */
function trimArray(file, key, keep) {
  const path = join(fixturesDir, file);
  const before = statSync(path).size;
  const data = JSON.parse(readFileSync(path, "utf8"));

  if (!Array.isArray(data[key])) {
    console.log(`  ${file}: поля ${key} нет, пропускаем`);
    return;
  }

  const original = data[key].length;
  data[key] = data[key].slice(0, keep);
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);

  const after = statSync(path).size;
  console.log(
    `  ${file}: ${key} ${original} → ${keep} записей, ` +
      `${(before / 1024).toFixed(0)} КБ → ${(after / 1024).toFixed(0)} КБ`,
  );
}

console.log("Обрезаем фикстуры:\n");
trimArray("sepolia-history.json", "items", 6);
trimArray("solana-empty-account.json", "result", 1);
console.log("\n✓ Готово");
