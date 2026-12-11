// Сборка пакета в два формата (ESM + CJS) с декларациями типов.
//
// Специально без tsup/esbuild: в этом окружении postinstall нативных
// зависимостей заблокирован, а tsc справляется сам, потому что умеет
// переписывать расширения импортов (`rewriteRelativeImportExtensions`).
// Меньше зависимостей — меньше поводов сломаться при установке у клиента.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync, readFileSync, copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");
const packageDir = process.cwd();

const pkgPath = join(packageDir, "package.json");
if (!existsSync(pkgPath)) {
  console.error("Не найден package.json — запускайте сборку из каталога пакета");
  process.exit(1);
}
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
const dist = join(packageDir, "dist");

/** Ищет tsc: сначала в корне монорепозитория, потом рядом с пакетом. */
function findTsc() {
  const candidates = [
    join(root, "node_modules", "typescript", "bin", "tsc"),
    join(packageDir, "node_modules", "typescript", "bin", "tsc"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  console.error("Не найден TypeScript. Выполните: pnpm install");
  process.exit(1);
}

const tsc = findTsc();

/** Запускает tsc с заданным набором опций. */
function compile(label, options) {
  const tsconfigPath = join(packageDir, `.tsconfig.build.${label}.json`);
  writeFileSync(tsconfigPath, JSON.stringify(options, null, 2));
  try {
    execFileSync(process.execPath, [tsc, "-p", tsconfigPath], {
      stdio: "inherit",
      cwd: packageDir,
    });
  } finally {
    rmSync(tsconfigPath, { force: true });
  }
}

const base = JSON.parse(readFileSync(join(root, "tsconfig.base.json"), "utf8"));

console.log(`\n▸ Сборка ${pkg.name}`);
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

// ── ESM ──
console.log("  · ESM + типы");
compile("esm", {
  ...base,
  compilerOptions: {
    ...base.compilerOptions,
    module: "ESNext",
    outDir: "dist",
    declaration: true,
    declarationMap: true,
    sourceMap: true,
  },
  include: ["src/**/*.ts"],
  exclude: ["test/**/*", "dist/**/*"],
});

// ── CJS ──
// Отдельный проход с module: CommonJS. Расширения переписываются в .js,
// поэтому после сборки переименовываем файлы в .cjs и правим ссылки.
console.log("  · CJS");
compile("cjs", {
  ...base,
  compilerOptions: {
    ...base.compilerOptions,
    module: "CommonJS",
    moduleResolution: "Node10",
    outDir: "dist-cjs",
    declaration: true,
    declarationMap: false,
    sourceMap: false,
    verbatimModuleSyntax: false,
  },
  include: ["src/**/*.ts"],
  exclude: ["test/**/*", "dist/**/*"],
});

// Переносим CJS рядом с ESM, меняя расширения
const cjsDir = join(packageDir, "dist-cjs");
if (existsSync(cjsDir)) {
  const { readdirSync, renameSync, statSync } = await import("node:fs");
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      const rel = full.slice(cjsDir.length + 1);
      const target = join(dist, rel);
      mkdirSync(dirname(target), { recursive: true });

      let content = readFileSync(full, "utf8");
      // Ссылки внутри CJS должны указывать на .cjs-файлы
      content = content.replace(/require\("(\.[^"]+)\.js"\)/g, 'require("$1.cjs")');

      const renamed = rel.endsWith(".d.ts")
        ? rel.replace(/\.d\.ts$/, ".d.cts")
        : rel.replace(/\.js$/, ".cjs");
      const outPath = join(dist, renamed);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, content);
    }
  };
  walk(cjsDir);
  rmSync(cjsDir, { recursive: true, force: true });
}

// ── Проверка результата ──
const expected = [
  "index.js",
  "index.cjs",
  "index.d.ts",
  "index.d.cts",
];
const missing = expected.filter((file) => !existsSync(join(dist, file)));
if (missing.length) {
  console.error(`\n✗ Не собрались файлы: ${missing.join(", ")}`);
  process.exit(1);
}

// CJS-точка входа должна требовать .cjs, иначе Node не поймёт тип
const cjsEntry = readFileSync(join(dist, "index.cjs"), "utf8");
if (/require\("\.[^"]+\.js"\)/.test(cjsEntry)) {
  console.error("\n✗ CJS ссылается на .js вместо .cjs");
  process.exit(1);
}

console.log(`✓ ${pkg.name} собран: dist/index.js, dist/index.cjs, типы\n`);
