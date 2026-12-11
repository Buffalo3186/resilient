// Полная проверка проекта: типы, сборка, тесты, упаковка.
// Живые сети сюда не входят — они требуют интернета и могут тормозить;
// для них отдельная команда: pnpm run verify:live

import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));

const stages = [
  ["Проверка типов", "typecheck.mjs"],
  ["Сборка пакетов", "build-all.mjs"],
  ["Тесты", "run-tests.mjs"],
  ["Проверка собранного пакета", "verify-package.mjs"],
  ["Проверка упаковки и установки", "verify-publish.mjs"],
];

const results = [];

for (const [title, script] of stages) {
  console.log(`\n${"═".repeat(60)}\n  ${title}\n${"═".repeat(60)}`);
  try {
    execFileSync(process.execPath, [join(scriptDir, script)], { stdio: "inherit" });
    results.push([title, true]);
  } catch {
    results.push([title, false]);
  }
}

console.log(`\n${"═".repeat(60)}\n  ИТОГ\n${"═".repeat(60)}`);
for (const [title, ok] of results) {
  console.log(`  ${ok ? "✓" : "✗"} ${title}`);
}

const failed = results.filter(([, ok]) => !ok).length;
if (failed) {
  console.error(`\n✗ Этапов с ошибками: ${failed}\n`);
  process.exit(1);
}
console.log("\n✓ Все проверки пройдены\n");
