/* ==========================================================================
   Код демонстрационного стенда.
   Это обычный потребитель библиотеки: наружу ничего своего не отдаёт,
   просто использует @resilient/rpc и @resilient/chains.
   ========================================================================== */
(function () {
  "use strict";

  const { ChainClient, TESTNETS, validateAddress, formatUnits, ResilientClient, TransportError } =
    window.Resilient;

  const DEMO_ADDRESSES = {
    sepolia: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    solana: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    tron: "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL",
  };

  const client = new ChainClient();
  let portfolios = [];
  let history = [];
  let historyFilter = "all";

  const $ = (selector) => document.querySelector(selector);
  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

  /* ───────────────────────── Состояние загрузки ───────────────────────── */

  function setStatus(text, kind) {
    $("#loadText").textContent = text;
    $("#loadDot").className = "dot" + (kind === "load" ? " load" : kind === "err" ? " err" : "");
  }

  /* ───────────────────────── Балансы ───────────────────────── */

  async function loadBalances() {
    setStatus("запросы к сетям…", "load");
    $("#loadHint").textContent = "";
    $("#refresh").disabled = true;

    const started = Date.now();
    const { portfolios: loaded, errors } = await client.portfolios(TESTNETS, DEMO_ADDRESSES);
    portfolios = loaded;

    const elapsed = Date.now() - started;

    if (!loaded.length) {
      setStatus("сети недоступны", "err");
      $("#chains").innerHTML =
        '<div class="verdict bad"><b>Ни одна сеть не ответила</b>' +
        esc(errors.map((e) => `${e.chain.name}: ${describeError(e.error)}`).join("; ")) +
        "</div>";
      $("#refresh").disabled = false;
      renderMetrics();
      return;
    }

    const totalRequests = client.stats().requests;
    setStatus(`${loaded.length} из ${TESTNETS.length} сетей · ${elapsed} мс`, errors.length ? "err" : "ok");
    $("#loadHint").textContent =
      `Выполнено за ${elapsed} мс, всего HTTP-запросов с начала работы: ${totalRequests}. ` +
      "Три сети укладываются в четыре запроса — за счёт пакетного режима.";

    if (errors.length) {
      $("#loadHint").textContent += " Не ответили: " +
        errors.map((e) => `${e.chain.name} (${describeError(e.error)})`).join(", ");
    }

    $("#chains").innerHTML = loaded.map(renderChain).join("");
    $("#refresh").disabled = false;
    renderMetrics();
  }

  function renderChain(portfolio) {
    const native = portfolio.assets.find((asset) => asset.isNative);
    const tokens = portfolio.assets.filter((asset) => !asset.isNative);
    const fee = portfolio.fee
      ? `${portfolio.fee.costFormatted} ${portfolio.fee.symbol}`
      : "нет данных";

    const tokenRows = tokens
      .map(
        (token) =>
          `<div class="asset"><span>${esc(token.symbol)}<span class="asset-name">${esc(token.name)}</span></span>` +
          `<b>${esc(token.formatted)}</b></div>`,
      )
      .join("");

    const failures = portfolio.failures.length
      ? `<div class="asset" style="color:var(--warn)"><span>Не загрузилось</span><b>${esc(
          portfolio.failures.map((f) => f.what).join(", "),
        )}</b></div>`
      : "";

    return (
      `<div class="chain">` +
        `<div class="mark" style="background:${portfolio.chain.color}">${esc(portfolio.chain.short)}</div>` +
        `<div class="chain-body">` +
          `<div class="chain-name">${esc(portfolio.chain.name)}<span class="tag">${esc(portfolio.chain.badge)}</span></div>` +
          `<div class="chain-addr">${esc(shortAddress(portfolio.address))}</div>` +
          `<div class="assets">` +
            `<div class="asset"><span>Нативный</span><b>${esc(native ? native.formatted : "—")} ${esc(portfolio.chain.symbol)}</b></div>` +
            tokenRows +
            `<div class="asset"><span>Комиссия сети</span><b>${esc(fee)}</b></div>` +
            failures +
          `</div>` +
        `</div>` +
      `</div>`
    );
  }

  function shortAddress(address) {
    return address.length > 20 ? `${address.slice(0, 10)}…${address.slice(-8)}` : address;
  }

  /* ───────────────────────── История ───────────────────────── */

  function renderFilters() {
    const options = [{ id: "all", label: "Все сети" }].concat(
      TESTNETS.map((chain) => ({ id: chain.id, label: chain.short })),
    );
    $("#filters").innerHTML = options
      .map(
        (option) =>
          `<button class="${historyFilter === option.id ? "on" : ""}" data-filter="${option.id}">${esc(option.label)}</button>`,
      )
      .join("");
  }

  async function loadHistory() {
    $("#historyBtn").disabled = true;
    $("#history").innerHTML = '<div class="hint">Запрашиваем историю из трёх сетей…</div>';

    const collected = [];
    const failures = [];

    // Сети обходим последовательно: у публичных узлов общий лимит
    for (const chain of TESTNETS) {
      try {
        const items = await client.history(chain, DEMO_ADDRESSES[chain.id], 6);
        items.forEach((item) => collected.push({ item, chain }));
      } catch (error) {
        failures.push(`${chain.name}: ${describeError(error)}`);
      }
    }

    history = collected.sort((a, b) => (b.item.timestamp ?? 0) - (a.item.timestamp ?? 0));
    historyFailures = failures;
    renderHistory();
    $("#historyBtn").disabled = false;
    renderMetrics();
  }

  let historyFailures = [];

  function renderHistory() {
    const filtered =
      historyFilter === "all" ? history : history.filter((entry) => entry.chain.id === historyFilter);

    const failureNote = historyFailures.length
      ? `<div class="verdict bad" style="margin-bottom:12px"><b>Часть истории недоступна</b>${esc(historyFailures.join("; "))}</div>`
      : "";

    if (!filtered.length) {
      $("#history").innerHTML = failureNote + '<div class="hint">Операций не найдено.</div>';
      return;
    }

    $("#history").innerHTML =
      failureNote +
      filtered
        .map(({ item, chain }) => {
          const incoming = item.direction === "in";
          const when = item.timestamp
            ? new Date(item.timestamp).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
            : "—";
          const status =
            item.status === "failed"
              ? ' <span style="color:var(--err)">ошибка</span>'
              : item.status === "pending"
                ? ' <span style="color:var(--warn)">в обработке</span>'
                : "";

          return (
            `<div class="tx">` +
              `<div class="tx-icon ${incoming ? "tx-in" : "tx-out"}">${incoming ? "↓" : "↑"}</div>` +
              `<div class="tx-body">` +
                `<div class="tx-title">${incoming ? "Получено" : "Отправлено"} ${esc(item.symbol)}${status}</div>` +
                `<div class="tx-meta">${esc(chain.name)} · ${esc(when)}</div>` +
              `</div>` +
              `<div class="tx-right">` +
                `<div class="tx-amount">${incoming ? "+" : "−"}${esc(trimAmount(item.formatted))}</div>` +
                `<a class="tx-link" href="${esc(item.explorer)}" target="_blank" rel="noopener">обозреватель</a>` +
              `</div>` +
            `</div>`
          );
        })
        .join("");
  }

  /** Обрезает длинные хвосты нулей: 0.175244105000 -> 0.175244105 */
  function trimAmount(text) {
    if (!text.includes(".")) return text;
    return text.replace(/0+$/, "").replace(/\.$/, "");
  }

  /* ───────────────────────── Проверка адреса ───────────────────────── */

  function checkAddress() {
    const kind = $("#kind").value;
    const value = $("#addr").value.trim();
    const result = validateAddress(kind, value);
    const box = $("#verdict");
    box.style.display = "block";
    box.className = `verdict ${result.ok ? "ok" : "bad"}`;

    if (result.ok) {
      box.innerHTML = `<b>Адрес корректен</b>Проверка для семейства «${esc(kind)}» пройдена.`;
    } else {
      box.innerHTML = `<b>Адрес отклонён</b>${esc(result.reason ?? "неизвестная причина")}`;
    }
  }

  /* ───────────────────────── Метрики ───────────────────────── */

  function renderMetrics() {
    const stats = client.stats();
    const metrics = [
      ["Запросов", stats.requests],
      ["Успешных", stats.succeeded],
      ["Сбоев", stats.failed],
      ["В очереди", stats.throttled],
      ["Узлов", Object.keys(stats.hosts).length],
      ["Активных", stats.active],
    ];

    $("#metrics").innerHTML = metrics
      .map(([label, value]) => `<div class="metric"><b>${esc(value)}</b><span>${esc(label)}</span></div>`)
      .join("");
  }

  /* ───────────────────────── Моделирование сбоев ───────────────────────── */

  /** Разбирает ошибку в понятное описание — то, что покажет интерфейс. */
  function describeError(error) {
    if (TransportError.is(error)) return `${error.kind}: ${error.message}`;
    return error instanceof Error ? error.message : String(error);
  }

  /**
   * Создаёт клиент, который гарантированно падает заданным способом.
   * Так видно, как выглядит каждая ошибка для вызывающего кода.
   */
  function makeFaultyFetch(mode) {
    return async (input, init) => {
      const url = String(input);

      if (mode === "timeout") {
        // Промис не завершается вовсе — так ведёт себя зависшее соединение
        return new Promise(() => {});
      }
      if (mode === "rate_limit") {
        return new Response("Too Many Requests", {
          status: 429,
          headers: { "retry-after": "2" },
        });
      }
      if (mode === "network") {
        throw new TypeError("Failed to fetch");
      }
      if (mode === "decode") {
        return new Response("<html>502 Bad Gateway</html>", { status: 200 });
      }
      if (mode === "rpc") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32_602, message: "Invalid params" } }),
          { status: 200 },
        );
      }
      if (mode === "all-dead") {
        throw new TypeError("Failed to fetch");
      }

      // Заглушка на случай неизвестного режима
      void url;
      void init;
      throw new Error(`Неизвестный режим сбоя: ${mode}`);
    };
  }

  const FAULT_TITLES = {
    timeout: "Узел не ответил за отведённое время",
    rate_limit: "Узел ограничил частоту запросов",
    network: "Соединение не установилось",
    decode: "Ответ не удалось разобрать",
    rpc: "Узел отклонил вызов метода",
    "all-dead": "Ни один узел не ответил",
  };

  async function runFault(mode) {
    const box = $("#faultResult");
    box.innerHTML = '<div class="hint">Выполняем запрос…</div>';

    const endpoints =
      mode === "all-dead"
        ? ["https://node-a.invalid", "https://node-b.invalid"]
        : ["https://node.invalid"];

    const transport = new ResilientClient({
      fetch: makeFaultyFetch(mode),
      timeout: mode === "timeout" ? 1200 : 5000,
      retries: mode === "rate_limit" ? 1 : 0,
      rateLimitPauseMs: 300,
      maxConcurrent: 1,
      hostIntervalMs: 0,
      retryDelay: () => 200,
    });

    const started = Date.now();
    let output;

    try {
      await transport.postJson(endpoints[0], { jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] });
      output = { outcome: "Запрос неожиданно прошёл" };
    } catch (error) {
      if (!TransportError.is(error)) {
        output = { outcome: "Неожиданный тип ошибки", message: String(error) };
      } else {
        output = {
          kind: error.kind,
          message: error.message,
          retryable: error.retryable,
          ...(error.status !== undefined ? { status: error.status } : {}),
          ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
          hint: error.hint,
        };
      }
    }

    const elapsed = Date.now() - started;

    box.innerHTML =
      `<div class="verdict ${output.kind ? "bad" : "ok"}" style="margin-bottom:10px">` +
        `<b>${esc(FAULT_TITLES[mode] ?? "Сбой")}</b>` +
        `Обработано за ${elapsed} мс. Вызывающий код получает один объект с полем <code>kind</code>.` +
      `</div>` +
      `<pre>${esc(JSON.stringify(output, null, 2))}</pre>`;
  }

  /* ───────────────────────── События ───────────────────────── */

  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-filter], [data-fault]");
    if (!target) return;

    if (target.dataset.filter) {
      historyFilter = target.dataset.filter;
      renderFilters();
      renderHistory();
      return;
    }
    if (target.dataset.fault) {
      runFault(target.dataset.fault);
    }
  });

  $("#refresh").addEventListener("click", loadBalances);
  $("#historyBtn").addEventListener("click", loadHistory);
  $("#addr").addEventListener("input", checkAddress);
  $("#kind").addEventListener("change", () => {
    // Подставляем пример адреса для выбранного семейства
    const samples = {
      evm: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
      solana: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
      tron: "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL",
    };
    $("#addr").value = samples[$("#kind").value] ?? "";
    checkAddress();
  });

  /* ───────────────────────── Старт ───────────────────────── */

  renderFilters();
  checkAddress();
  renderMetrics();
  loadBalances();

  // Обновляем метрики, пока идут фоновые запросы
  setInterval(renderMetrics, 1500);

  window.addEventListener("online", () => loadBalances());
})();
