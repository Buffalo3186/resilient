// Проверка готовности репозитория к первому push.
//
// Скрипт ничего не отправляет на GitHub: push требует вашей авторизации.
// Он проверяет, что репозиторий в правильном состоянии, и печатает
// следующие шаги.
//
// Запуск: node scripts/check-repo.mjs

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");

const GIT = "C:\\Пенсия\\.tools\\PortableGit\\cmd\\git.exe";
const GH = "C:\\Пенсия\\.tools\\gh\\bin\\gh.exe";

let problems = 0;

const green = (text) => `\u001b[32m${text}\u001b[0m`;
const red = (text) => `\u001b[31m${text}\u001b[0m`;
const yellow = (text) => `\u001b[33m${text}\u001b[0m`;

function ok(text) {
  console.log(`  ${green("✓")} ${text}`);
}
function fail(text) {
  problems += 1;
  console.log(`  ${red("✗")} ${text}`);
}
function warn(text) {
  console.log(`  ${yellow("!")} ${text}`);
}

/** Запускает команду и возвращает её вывод. */
function run(command, args, options = {}) {
  try {
    return execFileSync(command, args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    }).trim();
  } catch (error) {
    return { error: String(error.stderr || error.message).trim() };
  }
}

console.log("\n=== Инструменты ===");

if (existsSync(GIT)) {
  ok(`git: ${run(GIT, ["--version"])}`);
} else {
  fail(`git не найден: ${GIT}`);
}

if (existsSync(GH)) {
  ok(`gh: ${run(GH, ["--version"]).split("\n")[0]}`);
} else {
  warn(`gh не найден: ${GH} — не обязателен, но с ним проще войти`);
}

console.log("\n=== Состояние репозитория ===");

if (!existsSync(join(root, ".git"))) {
  fail("репозиторий не инициализирован: нет каталога .git");
  console.log("\nВыполните: git init && git add -A && git commit");
  process.exit(1);
}
ok("репозиторий инициализирован");

const branch = run(GIT, ["branch", "--show-current"]);
if (branch === "main") ok("ветка main");
else fail(`ветка «${branch}», ожидается main`);

const remote = run(GIT, ["remote", "get-url", "origin"]);
if (typeof remote === "string" && remote.startsWith("http")) {
  ok(`remote origin: ${remote}`);

  // Адрес в remote должен совпадать с тем, что указан в package.json.
  // В манифесте он записан в формате git+https://…git, в remote — без префикса.
  const manifest = JSON.parse(readFileSync(join(root, "packages", "rpc", "package.json"), "utf8"));
  const declared = manifest.repository?.url ?? "";
  const declaredPlain = declared.replace(/^git\+/, "");
  if (declaredPlain === remote) {
    ok("адрес в package.json совпадает с remote");
  } else {
    fail(`расхождение: package.json указывает ${declaredPlain}, а remote — ${remote}`);
  }
} else {
  fail("remote origin не настроен");
}

const status = run(GIT, ["status", "--porcelain"]);
if (status === "") {
  ok("рабочий каталог чистый");
} else {
  const lines = String(status).split("\n");
  warn(`незакоммиченных изменений: ${lines.length}`);
  lines.slice(0, 5).forEach((line) => console.log(`      ${line}`));
}

const commitCount = run(GIT, ["rev-list", "--count", "HEAD"]);
ok(`коммитов: ${commitCount}`);

const authors = String(run(GIT, ["log", "--format=%ae"])).split("\n");
const uniqueAuthors = [...new Set(authors)].filter(Boolean);
if (uniqueAuthors.includes("Buffalo3108@users.noreply.github.com")) {
  fail("в истории есть коммит от несуществующего аккаунта Buffalo3108");
} else {
  ok(`авторы коммитов: ${uniqueAuthors.join(", ")}`);
}

const tracked = String(run(GIT, ["ls-files"])).split("\n").filter(Boolean);
const junk = tracked.filter((file) => /node_modules|\/dist\/|\.tgz$/.test(file));
if (junk.length) {
  fail(`в репозиторий попали лишние файлы: ${junk.slice(0, 5).join(", ")}`);
} else {
  ok(`файлов в репозитории: ${tracked.length}, лишних нет`);
}

// README должен существовать: без него страница репозитория пустая
for (const file of ["README.md", "LICENSE", "CHANGELOG.md", ".gitignore", "PUBLISH.md"]) {
  if (existsSync(join(root, file))) ok(`есть ${file}`);
  else warn(`нет ${file}`);
}

console.log("\n=== Авторизация ===");

if (existsSync(GH)) {
  // Проверяем не текстом, а кодом возврата: при отсутствии входа gh пишет
  // сообщение в stderr и возвращает ненулевой код. Поиск подстроки
  // «Logged in» в этом случае даёт ложное срабатывание, потому что
  // при перехвате вывода строка оказывается пустой.
  const statusResult = run(GH, ["auth", "status"]);
  const failed = typeof statusResult === "object" && "error" in statusResult;
  const output = typeof statusResult === "string" ? statusResult : String(statusResult.error ?? "");

  if (!failed && /Logged in/i.test(output)) {
    ok("gh авторизован — можно загружать");
  } else {
    warn("gh не авторизован: перед push нужен вход");
    const hint = output.split("\n").find((line) => line.trim().length > 0);
    if (hint) console.log(`      ${hint.trim()}`);
  }
} else {
  warn("gh не установлен, авторизацию проверьте вручную");
}

console.log("\n=== Что делать дальше ===\n");
console.log(`  1. Создайте репозиторий: https://github.com/new
     Имя: resilient · Видимость: Public · Initialize: НИЧЕГО не отмечать
     (если добавить README, первый push будет отклонён)

  2. Войдите в GitHub:
     ${GH} auth login

  3. Настройте git и загрузите:
     ${GH} auth setup-git
     cd ${root}
     ${GIT} push -u origin main

  Разбор возможных ошибок — в PUBLISH.md\n`);

if (problems) {
  console.log(red(`Найдено проблем: ${problems}. Исправьте их перед push.\n`));
  process.exit(1);
}
console.log(green("Всё готово к публикации.\n"));
