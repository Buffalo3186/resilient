// Запуск тестов всех пакетов монорепозитория.
//
// Используется встроенный тест-раннер Node: он умеет исполнять TypeScript
// напрямую, поэтому vitest и его зависимости не нужны. Меньше пакетов —
// быстрее установка и меньше поверхность для атаки в цепочке поставок.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");
const packagesDir = join(root, "packages");

const packages = readdirSync(packagesDir).filter((name) =>
  existsSync(join(packagesDir, name, "package.json")),
);

if (!packages.length) {
  console.error("Не найдено ни одного пакета в packages/");
  process.exit(1);
}

let failed = 0;

for (const name of packages) {
  const dir = join(packagesDir, name);
  const hasTests = existsSync(join(dir, "test"));
  if (!hasTests) {
    console.log(`\n▸ ${name}: тестов нет, пропускаем`);
    continue;
  }

  console.log(`\n▸ Тесты ${name}`);
  try {
    execFileSync(process.execPath, ["--test", "test/**/*.test.ts"], {
      stdio: "inherit",
      cwd: dir,
    });
  } catch {
    failed += 1;
  }
}

if (failed) {
  console.error(`\n✗ Пакетов с упавшими тестами: ${failed}\n`);
  process.exit(1);
}
console.log("\n✓ Все тесты прошли\n");
