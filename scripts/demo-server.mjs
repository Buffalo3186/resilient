// Локальный статический сервер для демонстрационного стенда.
// Нужен потому, что со страницы file:// браузер блокирует запросы к узлам
// по CORS, и стенд не сможет показать живые данные.
//
// Запуск: node scripts/demo-server.mjs [порт]

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "..");
const port = Number(process.argv[2] ?? 8790);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".map": "application/json; charset=utf-8",
};

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://localhost:${port}`);
    let pathname = decodeURIComponent(url.pathname);

    if (pathname === "/") pathname = "/demo/";
    // Каталог без завершающего слэша — добавляем, чтобы отдать index.html
    if (!pathname.endsWith("/") && !extname(pathname)) pathname += "/";
    if (pathname.endsWith("/")) pathname += "index.html";

    // Защита от выхода за пределы каталога проекта
    const target = resolve(join(root, normalize(pathname)));
    if (!target.startsWith(root + sep)) {
      response.writeHead(403);
      response.end("forbidden");
      return;
    }

    const info = await stat(target);
    if (!info.isFile()) {
      response.writeHead(404);
      response.end(`not a file: ${pathname}`);
      return;
    }

    const body = await readFile(target);
    response.writeHead(200, {
      "content-type": TYPES[extname(target)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(body);
  } catch (error) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end(`не найдено: ${error instanceof Error ? error.message : String(error)}`);
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Стенд доступен: http://127.0.0.1:${port}/demo/`);
  console.log("Остановить: Ctrl+C");
});
