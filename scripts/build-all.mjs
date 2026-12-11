// Сборка всех пакетов в порядке зависимостей.
// Порядок важен: chains зависит от rpc, и при сборке ему нужны
// готовые типы зависимости в dist.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");
const packagesDir = join(root, "packages");

/** Читает package.json пакета. */
function manifestOf(name) {
  return JSON.parse(readFileSync(join(packagesDir, name, "package.json"), "utf8"));
}

/** Сортирует пакеты топологически: зависимости собираются первыми. */
function orderPackages(names) {
  const ordered = [];
  const visiting = new Set();

  function visit(name) {
    if (ordered.includes(name) || visiting.has(name)) return;
    visiting.add(name);
    const manifest = manifestOf(name);
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      // Интересуют только пакеты этого же монорепозитория
      const local = names.find((candidate) => manifestOf(candidate).name === dependency);
      if (local) visit(local);
    }
    visiting.delete(name);
    ordered.push(name);
  }

  names.forEach(visit);
  return ordered;
}

const names = readdirSync(packagesDir).filter((name) =>
  existsSync(join(packagesDir, name, "package.json")),
);

const ordered = orderPackages(names);
console.log(`Порядок сборки: ${ordered.join(" → ")}\n`);

let failed = 0;

for (const name of ordered) {
  try {
    execFileSync(process.execPath, [join(scriptDir, "build.mjs")], {
      stdio: "inherit",
      cwd: join(packagesDir, name),
    });
  } catch {
    failed += 1;
    console.error(`\n✗ Пакет ${name} не собрался\n`);
  }
}

process.exit(failed ? 1 : 0);
