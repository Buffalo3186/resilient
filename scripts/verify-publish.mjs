// Проверка упаковки глазами заказчика: собираем tarball и ставим его
// в отдельный проект — так же, как это сделает тот, кто купит библиотеку.
// Ловит ошибки в "files", "exports" и путях к типам, которые сборка не видит.

import { execFileSync } from "node:child_process";
import { gunzipSync } from "node:zlib";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");
const sandbox = join(root, ".pack-check");

/**
 * Приводит путь к прямым слэшам.
 *
 * Нужно и для JSON, и для YAML: обратный слэш там управляющий символ,
 * и путь вида C:\Пенсия ломает разбор файла — на кириллице \П читается
 * как escape-последовательность. Ошибка проявляется только на путях
 * с не-ASCII символами, поэтому её легко не заметить.
 */
const toPosix = (value) => value.replace(/\\/g, "/");

/**
 * Приводит путь к прямым слэшам.
 *
 * Нужно и для JSON, и для YAML: в JSON обратный слэш — управляющий символ,
 * и путь вида C:\Пенсия ломает разбор файла (на кириллице \П читается
 * как escape-последовательность). В YAML по той же причине.
 */

// Для упаковки и установки нужен пакетный менеджер.
//
// Используем pnpm: он есть и в CI (ставится отдельным экшеном),
// и в этой сборке.
//
// Главная сложность — запустить его на Windows. Node с версии 18.20.2
// запрещает spawnSync для .cmd и .bat без shell (защита от подмены
// исполняемого файла), поэтому прямой запуск pnpm.cmd даёт EINVAL.
// Включать shell нежелательно: тогда аргументы склеиваются в строку
// и ломаются на путях с пробелами и кириллицей.
//
// Поэтому сначала пытаемся найти настоящий JavaScript-файл pnpm:
// в CI это pnpm.cmd в каталоге .bin, который лишь обёртка вокруг
// соседнего node_modules/pnpm/bin/pnpm.cjs. Найдя его, запускаем
// через node — без shell и без экранирования.
function describeTool(path) {
  if (/\.(mjs|cjs|js)$/i.test(path)) {
    return { command: process.execPath, args: [path] };
  }

  if (/\.(cmd|bat)$/i.test(path)) {
    // Обёртка Windows: ищем настоящий JS-файл рядом
    const real = resolveWindowsShim(path);
    if (real) return { command: process.execPath, args: [real] };
    // Не нашли — придётся через shell. Это запасной путь.
    return { command: path, args: [], shell: true };
  }

  if (/\.exe$/i.test(path)) {
    return { command: path, args: [] };
  }

  if (process.platform === "win32") return null;
  return { command: path, args: [] };
}

/**
 * Ищет настоящий JS-файл за обёрткой Windows.
 *
 * Обёртка вида `<корень>/.bin/pnpm.cmd` указывает на
 * `<корень>/pnpm/bin/pnpm.cjs`. Проверяем несколько типичных мест.
 */
function resolveWindowsShim(shimPath) {
  const dir = dirname(shimPath);
  const name = basename(shimPath).replace(/\.(cmd|bat)$/i, "");

  // Каталог .bin лежит внутри node_modules или рядом с ним
  const roots = [
    resolve(dir, ".."), // <root>/node_modules/.bin -> <root>/node_modules
    resolve(dir, "..", ".."),
  ];

  const candidates = [];
  for (const root of roots) {
    candidates.push(
      resolve(root, name, "bin", `${name}.cjs`),
      resolve(root, name, "bin", `${name}.mjs`),
      resolve(root, name, "bin", `${name}.js`),
      resolve(root, name, "bin", "pnpm.cjs"),
    );
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Ищет pnpm в PATH и рядом с Node. */
function findPnpm() {
  const pathEntries = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const suffixes = process.platform === "win32" ? [".cmd", ".exe"] : ["", ".cmd"];

  // Сначала PATH: там pnpm в CI
  for (const entry of pathEntries) {
    for (const suffix of suffixes) {
      const candidate = join(entry, `pnpm${suffix}`);
      if (!existsSync(candidate)) continue;
      const described = describeTool(candidate);
      if (described) return { ...described, path: candidate };
    }
  }

  // Затем каталог рядом с Node: в этой сборке pnpm лежит отдельным файлом
  // и в PATH не прописан.
  const nodeDir = dirname(process.execPath);
  for (const candidate of [
    resolve(nodeDir, "..", "pnpm", "bin", "pnpm.mjs"),
    resolve(nodeDir, "..", "..", "pnpm", "bin", "pnpm.mjs"),
  ]) {
    if (!existsSync(candidate)) continue;
    const described = describeTool(candidate);
    if (described) return { ...described, path: candidate };
  }

  return null;
}

const packageTool = findPnpm();

if (!packageTool) {
  console.error("Не найден pnpm. Установите его: npm install -g pnpm");
  process.exit(1);
}

console.log(`Пакетный менеджер: pnpm (${packageTool.path})\n`);

/** Запускает найденный пакетный менеджер. */
function runTool(args, options = {}) {
  const { shell, ...rest } = options;
  const command = packageTool.command;
  const fullArgs = [...packageTool.args, ...args];

  // JavaScript-файл запускаем через node, разобравшись с форматом модуля
  if (command === process.execPath && fullArgs[0]) {
    return runJavaScript(fullArgs[0], fullArgs.slice(1), { encoding: "utf8", ...rest });
  }

  return execFileSync(command, fullArgs, {
    encoding: "utf8",
    // shell нужен только как запасной путь на Windows, когда настоящий
    // JS-файл за обёрткой не нашёлся
    shell: shell ?? packageTool.shell ?? false,
    ...rest,
  });
}

/**
 * Запускает JavaScript-файл через node, разобравшись с форматом модуля.
 *
 * Расширение .cjs означает CommonJS, но pnpm кладёт в pnpm.cjs файл
 * с синтаксисом ESM — Node отказывается его грузить. Копировать файл
 * под именем .mjs нельзя: он подтягивает соседние модули относительно
 * своего расположения, и в копии пути ломаются. Поэтому используем
 * промежуточный загрузчик: он импортирует оригинал по абсолютному пути
 * и передаёт ему аргументы.
 */
function runJavaScript(file, args, options) {
  let entry = file;

  if (/\.cjs$/i.test(file)) {
    const head = readFileSync(file, "utf8").slice(0, 4000);
    if (/^\s*(import|export)\s/m.test(head)) {
      // Загрузчик кладём рядом с оригиналом, чтобы относительные импорты
      // внутри pnpm разрешались от его собственного каталога.
      // Аргументы передаём через process.argv: модуль читает их оттуда.
      const loader = join(dirname(file), ".pnpm-runner.mjs");
      const fileUrl = pathToFileURL(file).href;
      writeFileSync(
        loader,
        [
          `// Временный загрузчик: запускает ${basename(file)} как ESM`,
          `process.argv = [process.argv[0], ${JSON.stringify(file)}, ...process.argv.slice(2)];`,
          `await import(${JSON.stringify(fileUrl)});`,
          "",
        ].join("\n"),
      );
      entry = loader;
    }
  }

  return execFileSync(process.execPath, [entry, ...args], options);
}

let passed = 0;
let failed = 0;

/**
 * Читает список файлов из tarball.
 *
 * Разбираем архив сами, а не через внешний tar: он не понимает пути
 * с кириллицей (в этом проекте каталог называется «Пенсия») и падает
 * с «Failed to open archive». Формат tar простой: заголовок 512 байт,
 * затем данные с выравниванием до 512.
 */
function tarballFiles(tarball) {
  const raw = readFileSync(tarball);
  const data = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
  const files = [];

  for (let offset = 0; offset + 512 <= data.length; ) {
    const header = data.subarray(offset, offset + 512);

    // Пустое имя означает конец архива
    const name = readCString(header, 0, 100);
    if (!name) break;

    const sizeField = readCString(header, 124, 12).trim();
    const size = sizeField ? Number.parseInt(sizeField, 8) : 0;

    // Префикс используется для длинных путей
    const prefix = readCString(header, 345, 155);
    const full = prefix ? `${prefix}/${name}` : name;
    files.push(full.replace(/^\.\//, ""));

    // Данные выравниваются до 512 байт
    offset += 512 + Math.ceil(size / 512) * 512;
  }

  return files;
}

/** Читает строку до нулевого байта. */
function readCString(buffer, start, length) {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString("utf8").trim();
}

/** Извлекает файл из tarball по имени. */
function tarballFile(tarball, wanted) {
  const raw = readFileSync(tarball);
  const data = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;

  for (let offset = 0; offset + 512 <= data.length; ) {
    const header = data.subarray(offset, offset + 512);
    const name = readCString(header, 0, 100);
    if (!name) break;

    const sizeField = readCString(header, 124, 12).trim();
    const size = sizeField ? Number.parseInt(sizeField, 8) : 0;
    const prefix = readCString(header, 345, 155);
    const full = (prefix ? `${prefix}/${name}` : name).replace(/^\.\//, "");

    if (full === wanted) {
      return data.subarray(offset + 512, offset + 512 + size).toString("utf8");
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return null;
}

/** Есть ли в архиве файл с таким суффиксом пути. */
function hasFile(files, suffix) {
  return files.some((file) => file.endsWith(suffix));
}

function check(name, ok, info = "") {
  if (ok) {
    passed += 1;
    console.log(`  OK   ${name}${info ? " :: " + info : ""}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${info ? " :: " + info : ""}`);
  }
}

console.log("═══ Упаковка пакетов ═══\n");
rmSync(sandbox, { recursive: true, force: true });
mkdirSync(sandbox, { recursive: true });

/** Собирает tarball пакета и возвращает путь.
 *
 * Имя архива задаём сами через --out. Без этого pnpm называет файл
 * по имени пакета, и для скоупа @resilient-labs/rpc получается
 * resilient-rpc-0.1.0.tgz — разбирать такой вывод регуляркой ненадёжно.
 */
function pack(packageDir, outFile) {
  const target = join(sandbox, outFile);
  runTool(["pack", "--out", target], { cwd: packageDir });
  return target;
}

const rpcDir = join(root, "packages", "rpc");
const chainsDir = join(root, "packages", "chains");

console.log("── @resilient-labs/rpc ──");
const rpcTarball = pack(rpcDir, "resilient-rpc.tgz");
check("tarball собран", existsSync(rpcTarball), rpcTarball.split(/[\\/]/).pop());

const rpcFiles = tarballFiles(rpcTarball);
const rpcManifest = JSON.parse(tarballFile(rpcTarball, "package/package.json"));

check("включены типы ESM", hasFile(rpcFiles, "dist/index.d.ts"));
check("включены типы CJS", hasFile(rpcFiles, "dist/index.d.cts"));
check("включён ESM-бандл", hasFile(rpcFiles, "dist/index.js"));
check("включён CJS-бандл", hasFile(rpcFiles, "dist/index.cjs"));
check("включён README", hasFile(rpcFiles, "README.md"));
check("включена лицензия", hasFile(rpcFiles, "LICENSE"));
check(
  "исходники не попали в пакет",
  !rpcFiles.some((f) => f.includes("/src/")),
  rpcFiles.filter((f) => f.includes("/src/")).join(", "),
);
check("тесты не попали в пакет", !rpcFiles.some((f) => f.includes("/test/")));

// Без publishConfig scope-пакет публикуется как закрытый и падает
// на бесплатном аккаунте с ошибкой доступа
check(
  "publishConfig открывает публичный доступ",
  rpcManifest.publishConfig?.access === "public",
  JSON.stringify(rpcManifest.publishConfig ?? {}),
);
check("указан репозиторий", typeof rpcManifest.repository?.url === "string", rpcManifest.repository?.url);
check("указан автор", Boolean(rpcManifest.author));
check("указано, куда писать об ошибках", typeof rpcManifest.bugs?.url === "string");

console.log("\n── @resilient-labs/chains ──");
const chainsTarball = pack(chainsDir, "resilient-chains.tgz");
check("tarball собран", existsSync(chainsTarball), chainsTarball.split(/[\\/]/).pop());

const chainsFiles = tarballFiles(chainsTarball);
check("включены типы", hasFile(chainsFiles, "dist/index.d.ts"));
check("включён CJS-бандл", hasFile(chainsFiles, "dist/index.cjs"));
check("исходники не попали", !chainsFiles.some((f) => f.includes("/src/")));

// Зависимость между пакетами должна указывать на версию, а не на workspace
const chainsManifest = JSON.parse(tarballFile(chainsTarball, "package/package.json"));
check(
  "workspace-зависимость заменена версией",
  /^\^\d+\.\d+\.\d+$/.test(chainsManifest.dependencies?.["@resilient-labs/rpc"] ?? ""),
  chainsManifest.dependencies?.["@resilient-labs/rpc"],
);

console.log("\n═══ Установка в чистый проект ═══\n");

const consumer = join(sandbox, "consumer");
mkdirSync(consumer, { recursive: true });

// @resilient-labs/chains зависит от @resilient-labs/rpc по версии, которой в реестре
// ещё нет. Установка должна взять локальный архив — так же поступит
// заказчик, если ставит библиотеку из файла.
//
// Подмена зависимости делается по-разному: npm читает поле overrides
// в package.json, pnpm 11 — секцию overrides в pnpm-workspace.yaml.
// Заполняем оба места, чтобы проверка работала с любым менеджером.

writeFileSync(
  join(consumer, "package.json"),
  JSON.stringify(
    {
      name: "consumer",
      version: "1.0.0",
      private: true,
      type: "module",
      dependencies: {
        // Пути пишем с прямыми слэшами: в JSON обратный слэш — управляющий
        // символ, и путь вида C:\Пенсия ломает разбор файла. Особенно это
        // заметно на каталогах с кириллицей: \П читается как escape-последовательность.
        "@resilient-labs/rpc": `file:${toPosix(rpcTarball)}`,
        "@resilient-labs/chains": `file:${toPosix(chainsTarball)}`,
      },
      overrides: {
        "@resilient-labs/rpc": `file:${toPosix(rpcTarball)}`,
      },
    },
    null,
    2,
  ),
);

// Пути в YAML пишем с прямыми слэшами — обратный слэш там управляющий символ.
writeFileSync(
  join(consumer, "pnpm-workspace.yaml"),
  `packages: []\noverrides:\n  "@resilient-labs/rpc": "file:${toPosix(rpcTarball)}"\n`,
);

runTool(["install", "--ignore-scripts"], { cwd: consumer, stdio: "inherit" });
check("пакеты установились", existsSync(join(consumer, "node_modules", "@resilient-labs", "rpc")));
check("связь между пакетами работает", existsSync(join(consumer, "node_modules", "@resilient-labs", "chains")));

// Проверяем ESM-импорт
writeFileSync(
  join(consumer, "esm-check.mjs"),
  `import { ResilientClient, TransportError, JsonRpcClient, poll } from "@resilient-labs/rpc";
import { ChainClient, TESTNETS, validateAddress, formatUnits } from "@resilient-labs/chains";

const results = [];
results.push(["ResilientClient", typeof ResilientClient === "function"]);
results.push(["TransportError", typeof TransportError === "function"]);
results.push(["JsonRpcClient", typeof JsonRpcClient === "function"]);
results.push(["poll", typeof poll === "function"]);
results.push(["ChainClient", typeof ChainClient === "function"]);
results.push(["TESTNETS", Array.isArray(TESTNETS) && TESTNETS.length === 3]);
results.push(["validateAddress", validateAddress("evm", "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045").ok === true]);
results.push(["formatUnits", formatUnits("1500000000000000000", 18) === "1.5"]);

// Проверяем, что клиент реально работает с подставным fetch
const client = new ResilientClient({
  fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
});
const data = await client.json("https://example.test/api");
results.push(["клиент работает", data.ok === true]);

console.log(JSON.stringify(results));
`,
);

const esmOutput = execFileSync(process.execPath, ["esm-check.mjs"], {
  cwd: consumer,
  encoding: "utf8",
});
const esmResults = JSON.parse(esmOutput.trim().split("\n").pop());
for (const [name, ok] of esmResults) {
  check(`ESM: ${name}`, ok);
}

// Проверяем CJS-require
writeFileSync(
  join(consumer, "cjs-check.cjs"),
  `const rpc = require("@resilient-labs/rpc");
const chains = require("@resilient-labs/chains");
console.log(JSON.stringify([
  ["require rpc", typeof rpc.ResilientClient === "function"],
  ["require chains", typeof chains.ChainClient === "function"],
  ["validateAddress", chains.validateAddress("tron", "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL").ok === true],
]));
`,
);

const cjsOutput = execFileSync(process.execPath, ["cjs-check.cjs"], {
  cwd: consumer,
  encoding: "utf8",
});
const cjsResults = JSON.parse(cjsOutput.trim().split("\n").pop());
for (const [name, ok] of cjsResults) {
  check(`CJS: ${name}`, ok);
}

console.log("\n═══ Проверка типов у потребителя ═══\n");

// TypeScript должен увидеть типы без дополнительных настроек
mkdirSync(join(consumer, "node_modules", ".bin"), { recursive: true });
cpSync(join(root, "node_modules", "typescript"), join(consumer, "node_modules", "typescript"), {
  recursive: true,
  dereference: true,
});

writeFileSync(
  join(consumer, "types-check.ts"),
  `import { ResilientClient, TransportError, JsonRpcClient } from "@resilient-labs/rpc";
import { ChainClient, TESTNETS, validateAddress } from "@resilient-labs/chains";
import type { Portfolio, Asset, ChainConfig } from "@resilient-labs/chains";

const client: ResilientClient = new ResilientClient({ timeout: 5000 });
const rpc: JsonRpcClient = new JsonRpcClient({ endpoints: ["https://a.test", "https://b.test"] });
const chains: ChainClient = new ChainClient();

const chain: ChainConfig = TESTNETS[0]!;
const check: { ok: boolean; reason?: string } = validateAddress(chain.kind, "0x00");

async function load(): Promise<Portfolio> {
  return chains.portfolio(chain, "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045");
}

async function guard(): Promise<string> {
  try {
    const data = await client.json<{ value: string }>("https://a.test");
    return data.value;
  } catch (error) {
    if (TransportError.is(error)) return error.kind;
    return "unknown";
  }
}

void load; void guard; void check; void rpc;
`,
);

try {
  execFileSync(
    process.execPath,
    [join(consumer, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "--strict", "--module", "ESNext", "--moduleResolution", "Bundler", "--target", "ES2022", "types-check.ts"],
    { cwd: consumer, stdio: "pipe", encoding: "utf8" },
  );
  check("типы видны без дополнительных настроек", true);
} catch (error) {
  const output = String(error.stdout || error.message);
  check("типы видны без дополнительных настроек", false, output.split("\n").slice(0, 5).join(" | "));
}

console.log(`\n═══ ИТОГО: пройдено ${passed}, провалено ${failed} ═══\n`);

if (!failed) {
  console.log("Пакеты готовы к публикации: npm publish из каталога пакета\n");
  rmSync(sandbox, { recursive: true, force: true });
}

process.exit(failed ? 1 : 0);
