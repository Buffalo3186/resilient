// Проверка типов во всех пакетах. Отдельно от сборки: сборка проверяет,
// что код компилируется, а здесь ловим ошибки типов в тестах и src.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");
const packagesDir = join(root, "packages");

const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
if (!existsSync(tsc)) {
  console.error("Не найден TypeScript. Выполните: pnpm install");
  process.exit(1);
}

const packages = readdirSync(packagesDir).filter((name) =>
  existsSync(join(packagesDir, name, "package.json")),
);

let failed = 0;

for (const name of packages) {
  const dir = join(packagesDir, name);
  console.log(`\n▸ Типы ${name}`);
  try {
    execFileSync(process.execPath, [tsc, "--noEmit", "-p", "tsconfig.json"], {
      stdio: "inherit",
      cwd: dir,
    });
  } catch {
    failed += 1;
  }
}

if (failed) {
  console.error(`\n✗ Пакетов с ошибками типов: ${failed}\n`);
  process.exit(1);
}
console.log("\n✓ Типы в порядке\n");
