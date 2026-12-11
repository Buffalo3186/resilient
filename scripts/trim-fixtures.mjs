// Обрезка больших фикстур до разумного размера.
//
// Некоторые ответы узлов избыточны: Blockscout отдаёт 488 КБ истории
// на адрес, а нам для теста разбора хватает первых записей. Большие
// файлы замедляют тесты и засоряют репозиторий.
//
// Запуск: node scripts/trim-fixtures.mjs

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const fixturesDir = resolve(scriptDir, "..", "packages", "chains", "test", "fixtures");

/** Оставляет первые N элементов массива, сохраняя структуру ответа. */
function trimArray(file, key, keep) {
  const path = join(fixturesDir, file);

  // Фикстура могла быть переименована или удалена — это не ошибка
  if (!existsSync(path)) {
    console.log(`  ${file}: файла нет, пропускаем`);
    return;
  }

  const before = statSync(path).size;
  const data = JSON.parse(readFileSync(path, "utf8"));

  if (!Array.isArray(data[key])) {
    console.log(`  ${file}: поля ${key} нет, пропускаем`);
    return;
  }

  const original = data[key].length;
  if (original <= keep) {
    console.log(`  ${file}: уже ${original} записей, обрезать не нужно`);
    return;
  }

  data[key] = data[key].slice(0, keep);
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);

  const after = statSync(path).size;
  console.log(
    `  ${file}: ${key} ${original} → ${keep} записей, ` +
      `${(before / 1024).toFixed(0)} КБ → ${(after / 1024).toFixed(0)} КБ`,
  );
}

console.log("Обрезаем фикстуры:\n");
// Blockscout отдаёт всю историю адреса: для проверки разбора хватает
// нескольких записей, а 500 КБ в репозитории ни к чему.
trimArray("sepolia-history.json", "items", 6);
console.log("\n✓ Готово");
