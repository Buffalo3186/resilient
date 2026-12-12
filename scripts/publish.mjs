// Публикация обоих пакетов в npm в правильном порядке.
//
// Порядок важен: @resilient-labs/chains зависит от @resilient-labs/rpc, и если
// опубликовать их наоборот, установка chains будет ссылаться на пакет,
// которого ещё нет в реестре.
//
// Скрипт сначала убеждается, что вход выполнен, затем собирает пакеты
// и публикует их. Всё, что нужно от пользователя — заранее выполнить
// pnpm login.
//
// Запуск: node scripts/publish.mjs [--dry-run]

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");

const dryRun = process.argv.includes("--dry-run");

const green = (text) => `\u001b[32m${text}\u001b[0m`;
const red = (text) => `\u001b[31m${text}\u001b[0m`;
const yellow = (text) => `\u001b[33m${text}\u001b[0m`;

/**
 * Ищет pnpm.
 *
 * В этой сборке Node нет npm, а pnpm лежит отдельным файлом рядом.
 * В обычном окружении pnpm может быть в PATH — проверяем оба места.
 */
function findPnpm() {
  const pathEntries = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const suffixes = process.platform === "win32" ? [".cmd", ".exe"] : ["", ".cmd"];

  for (const entry of pathEntries) {
    for (const suffix of suffixes) {
      const candidate = join(entry, `pnpm${suffix}`);
      if (existsSync(candidate)) return candidate;
    }
  }

  const nodeDir = dirname(process.execPath);
  for (const candidate of [
    resolve(nodeDir, "..", "pnpm", "bin", "pnpm.mjs"),
    resolve(nodeDir, "..", "..", "pnpm", "bin", "pnpm.mjs"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }

  return null;
}

const pnpmPath = findPnpm();
if (!pnpmPath) {
  console.error(red("Не найден pnpm. Установите его: npm install -g pnpm"));
  process.exit(1);
}

const isJavaScript = /\.(mjs|cjs|js)$/i.test(pnpmPath);

/**
 * Дочерние процессы запускаются с каталогом Node в PATH.
 *
 * pnpm вызывает `node` для своих скриптов, а в этой сборке каталог Node
 * в PATH не прописан: получается «'node' is not recognized». Добавляем
 * его только для дочерних процессов, не трогая окружение пользователя.
 */
const childEnv = {
  ...process.env,
  PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
};

/** Запускает pnpm. */
function pnpm(args, options = {}) {
  const command = isJavaScript ? process.execPath : pnpmPath;
  const fullArgs = isJavaScript ? [pnpmPath, ...args] : args;
  return execFileSync(command, fullArgs, {
    encoding: "utf8",
    cwd: root,
    env: childEnv,
    ...options,
  });
}

console.log("\n=== Проверка входа в npm ===\n");

try {
  const user = pnpm(["whoami"]).trim();
  console.log(`  ${green("✓")} вход выполнен: ${user}`);
} catch {
  console.error(`  ${red("✗")} вход в npm не выполнен\n`);
  console.log("Выполните вход — команда ниже. Пароль и код подтверждения");
  console.log("вводятся в открывшемся приглашении.\n");

  if (isJavaScript) {
    console.log(`  & "${process.execPath}" "${pnpmPath}" login\n`);
  } else {
    console.log(`  ${pnpmPath} login\n`);
  }

  console.log("Либо запишите токен в конфиг, если браузерный вход недоступен:");
  console.log('  Set-Content "$env:USERPROFILE\\.npmrc" "//registry.npmjs.org/:_authToken=ВАШ_ТОКЕН"\n');
  process.exit(1);
}

const packages = [
  { dir: join(root, "packages", "rpc"), name: "@resilient-labs/rpc" },
  { dir: join(root, "packages", "chains"), name: "@resilient-labs/chains" },
];

// Проверяем, что версия ещё не занята: повторная публикация той же
// версии отклоняется реестром, и лучше узнать об этом заранее.
console.log("\n=== Проверка версий ===\n");

for (const pkg of packages) {
  const manifest = JSON.parse(readFileSync(join(pkg.dir, "package.json"), "utf8"));
  pkg.version = manifest.version;

  let published = null;
  try {
    published = pnpm(["view", `${pkg.name}@${pkg.version}`, "version"]).trim();
  } catch {
    // Пакета или версии ещё нет — это нормально для первой публикации
  }

  if (published) {
    console.error(`  ${red("✗")} ${pkg.name}@${pkg.version} уже опубликован`);
    console.error(`     Поднимите версию в packages/${pkg.name.split("/")[1]}/package.json\n`);
    process.exit(1);
  }
  console.log(`  ${green("✓")} ${pkg.name}@${pkg.version} — свободна`);
}

console.log("\n=== Сборка ===\n");

try {
  pnpm(["run", "build"], { stdio: "inherit" });
  console.log(`\n  ${green("✓")} пакеты собраны`);
} catch {
  console.error(`\n  ${red("✗")} сборка не прошла — публикация отменена\n`);
  process.exit(1);
}

console.log("\n=== Публикация ===\n");

for (const pkg of packages) {
  const args = ["publish", "--access", "public", "--no-git-checks"];
  if (dryRun) args.push("--dry-run");

  console.log(`  ${pkg.name}@${pkg.version}${dryRun ? " (пробный запуск)" : ""}`);
  try {
    const output = pnpm(args, { cwd: pkg.dir });
    const summary = String(output)
      .split("\n")
      .filter((line) => line.trim())
      .slice(-2)
      .join(" ");
    console.log(`    ${green("✓")} опубликован ${summary}\n`);
  } catch (error) {
    const message = String(error.stdout ?? "") + String(error.stderr ?? error.message);
    console.error(`    ${red("✗")} не опубликован`);
    console.error(`    ${message.split("\n").filter(Boolean).slice(-3).join("\n    ")}\n`);
    process.exit(1);
  }
}

console.log(green("Оба пакета опубликованы.\n"));
console.log("Проверить:");
console.log("  https://www.npmjs.com/package/@resilient-labs/rpc");
console.log("  https://www.npmjs.com/package/@resilient-labs/chains\n");
console.log(yellow("Не забудьте добавить раздел в CHANGELOG.md и поставить тег:"));
console.log("  git tag v0.1.0 && git push origin v0.1.0\n");
