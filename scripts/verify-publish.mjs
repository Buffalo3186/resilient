// Проверка упаковки глазами заказчика: собираем tarball и ставим его
// в отдельный проект — так же, как это сделает тот, кто купит библиотеку.
// Ловит ошибки в "files", "exports" и путях к типам, которые сборка не видит.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");
const sandbox = join(root, ".pack-check");

// pnpm в этом окружении лежит рядом с Node, но в CI он установлен
// отдельным экшеном и доступен через PATH. Причём там это shell-скрипт,
// а не JavaScript: запускать его через node нельзя — получится
// «SyntaxError: missing ) after argument list». Поэтому определяем тип
// файла и выбираем способ запуска.
function findPnpm() {
  /** Решает, как запускать найденный файл. */
  const describe = (path) => {
    const isJavaScript = /\.(mjs|cjs|js)$/i.test(path);
    return {
      command: isJavaScript ? process.execPath : path,
      args: isJavaScript ? [path] : [],
    };
  };

  const candidates = [];

  // Явные подсказки из окружения
  if (process.env.PNPM_HOME) {
    candidates.push(join(process.env.PNPM_HOME, "pnpm"));
    candidates.push(join(process.env.PNPM_HOME, "pnpm.cjs"));
  }

  // Рядом с Node: <node>/bin/node.exe -> <...>/pnpm/bin/pnpm.mjs
  candidates.push(resolve(dirname(process.execPath), "..", "pnpm", "bin", "pnpm.mjs"));
  candidates.push(resolve(dirname(process.execPath), "..", "..", "pnpm", "bin", "pnpm.mjs"));

  for (const candidate of candidates) {
    if (existsSync(candidate)) return describe(candidate);
  }

  // Поиск в PATH: там может лежать исполняемый файл или обёртка
  const pathEntries = (process.env.PATH ?? "").split(delimiter);
  for (const entry of pathEntries) {
    if (!entry) continue;
    for (const name of ["pnpm.cmd", "pnpm.exe", "pnpm.cjs", "pnpm.mjs", "pnpm"]) {
      const candidate = join(entry, name);
      if (existsSync(candidate)) return describe(candidate);
    }
  }

  return null;
}

const pnpm = findPnpm();
if (!pnpm) {
  console.error("Не найден pnpm. Установите его или выполните проверку вручную.");
  process.exit(1);
}

/** Запускает pnpm с нужными аргументами. */
function runPnpm(args, options = {}) {
  return execFileSync(pnpm.command, [...pnpm.args, ...args], { encoding: "utf8", ...options });
}

let passed = 0;
let failed = 0;

/** Читает список файлов из tarball. Пути приходят с префиксом "package/". */
function tarballFiles(tarball) {
  return execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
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
 * Имя файла задаём сами через --out: pnpm pack по умолчанию называет
 * архив по имени пакета, и для скоупа @resilient/rpc получается
 * resilient-rpc-0.1.0.tgz — разбирать этот вывод регуляркой ненадёжно.
 */
function pack(packageDir, outFile) {
  const target = join(sandbox, outFile);
  runPnpm(["pack", "--out", target], { cwd: packageDir });
  return target;
}

const rpcDir = join(root, "packages", "rpc");
const chainsDir = join(root, "packages", "chains");

console.log("── @resilient/rpc ──");
const rpcTarball = pack(rpcDir, "resilient-rpc.tgz");
check("tarball собран", existsSync(rpcTarball), rpcTarball.split(/[\\/]/).pop());

const rpcFiles = tarballFiles(rpcTarball);
const rpcManifest = JSON.parse(
  execFileSync("tar", ["-xzOf", rpcTarball, "package/package.json"], { encoding: "utf8" }),
);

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

console.log("\n── @resilient/chains ──");
const chainsTarball = pack(chainsDir, "resilient-chains.tgz");
check("tarball собран", existsSync(chainsTarball), chainsTarball.split(/[\\/]/).pop());

const chainsFiles = tarballFiles(chainsTarball);
check("включены типы", hasFile(chainsFiles, "dist/index.d.ts"));
check("включён CJS-бандл", hasFile(chainsFiles, "dist/index.cjs"));
check("исходники не попали", !chainsFiles.some((f) => f.includes("/src/")));

// Зависимость между пакетами должна указывать на версию, а не на workspace
const chainsManifest = JSON.parse(
  execFileSync("tar", ["-xzOf", chainsTarball, "package/package.json"], { encoding: "utf8" }),
);
check(
  "workspace-зависимость заменена версией",
  /^\^\d+\.\d+\.\d+$/.test(chainsManifest.dependencies?.["@resilient/rpc"] ?? ""),
  chainsManifest.dependencies?.["@resilient/rpc"],
);

console.log("\n═══ Установка в чистый проект ═══\n");

const consumer = join(sandbox, "consumer");
mkdirSync(consumer, { recursive: true });

// @resilient/chains зависит от @resilient/rpc по версии, которой в реестре
// ещё нет. Установка должна взять локальный архив — так же поступит
// заказчик, если ставит библиотеку из файла.
writeFileSync(
  join(consumer, "package.json"),
  JSON.stringify(
    {
      name: "consumer",
      version: "1.0.0",
      private: true,
      type: "module",
      dependencies: {
        "@resilient/rpc": `file:${rpcTarball}`,
        "@resilient/chains": `file:${chainsTarball}`,
      },
    },
    null,
    2,
  ),
);

// Начиная с pnpm 11 настройки читаются только из pnpm-workspace.yaml:
// поле "pnpm" в package.json игнорируется.
// Пути в YAML пишем с прямыми слэшами — обратный слэш там управляющий символ.
const toPosix = (value) => value.replace(/\\/g, "/");
writeFileSync(
  join(consumer, "pnpm-workspace.yaml"),
  `packages: []\noverrides:\n  "@resilient/rpc": "file:${toPosix(rpcTarball)}"\n`,
);

runPnpm(["install", "--ignore-scripts"], { cwd: consumer, stdio: "inherit" });
check("пакеты установились", existsSync(join(consumer, "node_modules", "@resilient", "rpc")));
check("связь между пакетами работает", existsSync(join(consumer, "node_modules", "@resilient", "chains")));

// Проверяем ESM-импорт
writeFileSync(
  join(consumer, "esm-check.mjs"),
  `import { ResilientClient, TransportError, JsonRpcClient, poll } from "@resilient/rpc";
import { ChainClient, TESTNETS, validateAddress, formatUnits } from "@resilient/chains";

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
  `const rpc = require("@resilient/rpc");
const chains = require("@resilient/chains");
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
  `import { ResilientClient, TransportError, JsonRpcClient } from "@resilient/rpc";
import { ChainClient, TESTNETS, validateAddress } from "@resilient/chains";
import type { Portfolio, Asset, ChainConfig } from "@resilient/chains";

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
