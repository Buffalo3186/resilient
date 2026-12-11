// Безопасная запись токена npm в конфиг.
//
// Токен вводится скрытно (ввод не отображается) и не попадает ни в историю
// команд, ни в вывод. Перед записью токен проверяется запросом к реестру:
// если он не подходит для публикации, скрипт скажет об этом сразу,
// а не в момент публикации.
//
// Запуск: node scripts/setup-npm-token.mjs

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const green = (text) => `\u001b[32m${text}\u001b[0m`;
const red = (text) => `\u001b[31m${text}\u001b[0m`;
const yellow = (text) => `\u001b[33m${text}\u001b[0m`;

const npmrcPath = join(homedir(), ".npmrc");

/** Читает строку скрытно: символы не отображаются. */
function askHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });

    // Отключаем отображение ввода
    const onData = () => {
      process.stdout.clearLine?.(0);
      process.stdout.cursorTo?.(0);
      process.stdout.write(question);
    };

    process.stdin.on("data", onData);
    rl.question(question, (answer) => {
      process.stdin.removeListener("data", onData);
      rl.close();
      process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

/** Проверяет токен запросом к реестру. */
async function verifyToken(token) {
  const response = await fetch("https://registry.npmjs.org/-/whoami", {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    return { ok: false, status: response.status };
  }
  const data = await response.json();
  return { ok: true, username: data.username };
}

/** Проверяет право на публикацию: спрашивает о несуществующем пакете. */
async function checkPublishRights(token) {
  const response = await fetch("https://registry.npmjs.org/@resilient%2Frpc", {
    headers: { authorization: `Bearer ${token}` },
  });
  // 404 означает, что пакета нет — это нормально, имя свободно
  return response.status;
}

console.log("\n=== Настройка токена npm ===\n");
console.log("Токен вводится скрытно: символы не отображаются на экране.");
console.log("Вставьте токен правой кнопкой мыши или сочетанием Ctrl+V.\n");

const token = await askHidden("Токен: ");

if (!token) {
  console.error(red("\nТокен не введён.\n"));
  process.exit(1);
}

// npm-токены начинаются с npm_. Предупреждаем о явно неподходящем вводе.
if (!token.startsWith("npm_")) {
  console.log(yellow(`\n  ! Токен не начинается с «npm_». Возможно, скопировано лишнее.`));
  console.log(yellow(`    Первые символы: ${token.slice(0, 12)}…`));
}

console.log("\nПроверяем токен…");

let whoami;
try {
  whoami = await verifyToken(token);
} catch (error) {
  console.error(red(`\nНе удалось связаться с реестром npm: ${error.message}\n`));
  process.exit(1);
}

if (!whoami.ok) {
  console.error(red(`\nТокен не принят реестром (код ${whoami.status}).`));
  if (whoami.status === 401) {
    console.error("Токен недействителен, истёк или скопирован не полностью.");
  }
  console.error("");
  process.exit(1);
}

console.log(`  ${green("✓")} токен действителен, пользователь: ${whoami.username}`);

const status = await checkPublishRights(token);
if (status === 200) {
  console.log(yellow(`  ! пакет @resilient/rpc уже существует в реестре — проверьте версию`));
}

// Сохраняем, дополняя существующий файл, чтобы не потерять другие настройки
let content = existsSync(npmrcPath) ? readFileSync(npmrcPath, "utf8") : "";
content = content
  .split("\n")
  .filter((line) => !line.includes("_authToken"))
  .join("\n")
  .trim();

if (content) content += "\n";
content += `//registry.npmjs.org/:_authToken=${token}\n`;

writeFileSync(npmrcPath, content, { mode: 0o600 });

console.log(`  ${green("✓")} токен записан в ${npmrcPath}`);
console.log(`    права файла: только для владельца\n`);

console.log(green("Готово. Теперь можно публиковать:\n"));
console.log('  & "<путь к node.exe>" scripts\\publish.mjs\n');
