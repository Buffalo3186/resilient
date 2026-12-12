// Сборка библиотеки в один файл для браузера.
//
// Демонстрационный стенд подключает библиотеку тегом <script>, поэтому
// нужен один самодостаточный файл вместо дерева ES-модулей. Бандлеров
// в проекте нет намеренно, а задача здесь простая: модули ссылаются
// друг на друга только относительными путями и одним пакетным импортом.
//
// Собираем в формат IIFE: содержимое модулей оборачивается в функции,
// а импорты превращаются в обращения к общему объекту модулей.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");
const rpcDist = join(root, "packages", "rpc", "dist");
const chainsDist = join(root, "packages", "chains", "dist");
const output = process.argv[2] ?? join(root, "demo", "vendor", "resilient.js");

/**
 * Порядок модулей: зависимости раньше зависимых.
 * Читаем из dist — там уже обычный JavaScript без типов.
 */
const MODULES = [
  { id: "rpc/types", file: join(rpcDist, "types.js") },
  { id: "rpc/errors", file: join(rpcDist, "errors.js") },
  { id: "rpc/limits", file: join(rpcDist, "limits.js") },
  { id: "rpc/client", file: join(rpcDist, "client.js") },
  { id: "rpc/jsonrpc", file: join(rpcDist, "jsonrpc.js") },
  { id: "rpc/index", file: join(rpcDist, "index.js") },
  { id: "chains/types", file: join(chainsDist, "types.js") },
  { id: "chains/address", file: join(chainsDist, "address.js") },
  { id: "chains/units", file: join(chainsDist, "units.js") },
  { id: "chains/networks", file: join(chainsDist, "networks.js") },
  { id: "chains/adapters", file: join(chainsDist, "adapters.js") },
  { id: "chains/index", file: join(chainsDist, "index.js") },
];

/** Разбирает относительный импорт в идентификатор модуля. */
function resolveImport(fromId, specifier) {
  // Пакетный импорт: @resilient-labs/rpc -> rpc/index
  if (specifier === "@resilient-labs/rpc") return "rpc/index";

  const [fromPackage] = fromId.split("/");
  const relative = specifier.replace(/^\.\//, "").replace(/\.js$/, "");
  return `${fromPackage}/${relative}`;
}

/**
 * Превращает модуль в тело функции.
 *
 * Импорты заменяются на обращения к объекту `__modules`:
 *   import { X } from "./y.js"  ->  const { X } = __modules["pkg/y"];
 * Экспорты собираются в объект, который вернёт функция модуля.
 */
function transform(source, id) {
  const importedNames = new Map(); // локальное имя -> модуль-источник
  const exported = new Set();
  let code = source;

  // import { a, b as c } from "..."
  code = code.replace(
    /import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["'];?/g,
    (_match, names, specifier) => {
      const target = resolveImport(id, specifier);
      const bindings = names
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => {
          const [original, local] = entry.split(/\s+as\s+/).map((part) => part.trim());
          importedNames.set(local ?? original, target);
          return `${local ?? original}: ${local ?? original}`;
        });
      return `const { ${bindings.join(", ")} } = __modules[${JSON.stringify(target)}];`;
    },
  );

  // import * as ns from "..."
  code = code.replace(
    /import\s*\*\s*as\s+(\w+)\s*from\s*["']([^"']+)["'];?/g,
    (_match, name, specifier) =>
      `const ${name} = __modules[${JSON.stringify(resolveImport(id, specifier))}];`,
  );

  // import "..." (побочный эффект) — подключаем модуль
  code = code.replace(
    /import\s*["']([^"']+)["'];?/g,
    (_match, specifier) =>
      `__modules[${JSON.stringify(resolveImport(id, specifier))}];`,
  );

  // export { X } from "..." — реэкспорт из другого модуля.
  // Проверяем раньше обычного export {}, иначе он перехватит эту форму.
  code = code.replace(
    /export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["'];?/g,
    (_match, names, specifier) => {
      const target = resolveImport(id, specifier);
      names
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .forEach((entry) => {
          const [original, alias] = entry.split(/\s+as\s+/).map((part) => part.trim());
          exported.add(`${alias ?? original}: __modules[${JSON.stringify(target)}].${original}`);
        });
      return "";
    },
  );

  // export { a, b as c } — собираем список имён для возврата
  code = code.replace(/export\s*\{([^}]*)\};?/g, (_match, names) => {
    names
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .forEach((entry) => {
        const [original, alias] = entry.split(/\s+as\s+/).map((part) => part.trim());
        exported.add(`${alias ?? original}: ${original}`);
      });
    return "";
  });

  // export {} без имён — модуль только с типами, наружу ничего не отдаёт
  code = code.replace(/export\s*\{\s*\};?/g, "");

  // export const/let/var/function/class Name
  code = code.replace(
    /export\s+(const|let|var|function|class|async function)\s+([A-Za-z_$][\w$]*)/g,
    (_match, kind, name) => {
      exported.add(`${name}: ${name}`);
      return `${kind} ${name}`;
    },
  );

  return {
    code,
    exports: Array.from(exported),
  };
}

/** Собирает всё в один файл. */
function bundle() {
  const parts = [];
  const missing = [];

  for (const module of MODULES) {
    if (!existsSync(module.file)) {
      missing.push(module.file);
      continue;
    }
    const source = readFileSync(module.file, "utf8");
    const { code, exports } = transform(source, module.id);
    parts.push(
      `// ── ${module.id} ──\n__modules[${JSON.stringify(module.id)}] = (function () {\n` +
        `${code}\nreturn { ${exports.join(", ")} };\n})();`,
    );
  }

  if (missing.length) {
    console.error("Не найдены собранные модули. Сначала выполните: pnpm run build");
    missing.forEach((file) => console.error(`  · ${file}`));
    process.exit(1);
  }

  const banner = `/*!
 * Resilient — транспорт с повторами и адаптеры блокчейнов.
 * Собрано из @resilient-labs/rpc и @resilient-labs/chains для демонстрационного стенда.
 * Лицензия MIT.
 */
`;

  const body = `${banner}(function (global) {
  "use strict";

  // Общий объект модулей: импорты заменены на обращения к нему
  const __modules = {};

${parts.join("\n\n")}

  // Наружу отдаём публичные интерфейсы обоих пакетов
  const rpc = __modules["rpc/index"];
  const chains = __modules["chains/index"];

  global.ResilientRpc = rpc;
  global.ResilientChains = chains;

  // Удобные псевдонимы для кода стенда
  global.Resilient = Object.assign({}, rpc, chains);
})(typeof globalThis !== "undefined" ? globalThis : this);
`;

  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, body);

  const size = (readFileSync(output).length / 1024).toFixed(1);
  console.log(`✓ Библиотека собрана: ${output} (${size} КБ)`);
  console.log(`  модулей: ${MODULES.length}`);
}

bundle();
