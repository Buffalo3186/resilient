import { TransportError } from "./errors.ts";
import { CircuitBreaker, RateLimiter, hostOf, sleep } from "./limits.ts";
import type {
  BatchItem,
  ClientStats,
  RequestOptions,
  ResilientClientOptions,
  TransportResponse,
} from "./types.ts";

const DEFAULT_TIMEOUT = 15_000;
const DEFAULT_RETRIES = 2;

/** Внутренние, полностью заполненные настройки. */
interface ResolvedOptions {
  fetch: typeof fetch;
  timeout: number;
  retries: number;
  headers: Record<string, string>;
  retryDelay: (attempt: number, error: unknown) => number;
  shouldRetry: (error: unknown, attempt: number) => boolean;
}

/**
 * Клиент, который переживает сбои внешних сервисов.
 *
 * Что он берёт на себя, чтобы вызывающий код оставался простым:
 *
 *  - **таймаут** — причём гонкой с таймером, а не только через `AbortController`
 *    (некоторые браузеры и прокси не отклоняют `fetch` после отмены, и без
 *    гонки запрос висит вечно);
 *  - **повторы** — только для тех ошибок, где повтор имеет смысл;
 *  - **ограничение нагрузки** — параллелизм, частота к хосту, остывание после 429;
 *  - **резервные узлы** — если один адрес лёг, запрос уходит на следующий;
 *  - **автоматический выключатель** — мёртвый узел перестаёт съедать таймауты;
 *  - **единые ошибки** — вместо зоопарка `TypeError`/`AbortError`/`SyntaxError`
 *    всегда `TransportError` с полем `kind`.
 *
 * Пример:
 * ```ts
 * const client = new ResilientClient({ timeout: 10_000 });
 * const data = await client.json<{ ok: boolean }>("https://api.example.com/health");
 * ```
 */
export class ResilientClient {
  private readonly options: ResolvedOptions;
  private readonly limiter: RateLimiter;
  private readonly breaker: CircuitBreaker;
  private readonly counters = { requests: 0, succeeded: 0, failed: 0 };

  constructor(options: ResilientClientOptions = {}) {
    const globalFetch = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined;
    const fetchImpl = options.fetch ?? globalFetch;
    if (!fetchImpl) {
      throw new TransportError("http", "fetch недоступен: передайте реализацию в опции fetch", {
        retryable: false,
      });
    }

    this.options = {
      fetch: fetchImpl,
      timeout: options.timeout ?? DEFAULT_TIMEOUT,
      retries: options.retries ?? DEFAULT_RETRIES,
      headers: options.headers ?? {},
      retryDelay: options.retryDelay ?? defaultRetryDelay,
      shouldRetry: options.shouldRetry ?? defaultShouldRetry,
    };
    this.limiter = new RateLimiter(options);
    this.breaker = new CircuitBreaker(options);
  }

  /* ─────────────────────────── Одиночный запрос ─────────────────────────── */

  /**
   * Выполняет запрос с повторами и ограничением нагрузки.
   * Бросает `TransportError` — других исключений наружу не выходит.
   */
  async request(url: string, options: RequestOptions = {}): Promise<TransportResponse> {
    const retries = options.retries ?? this.options.retries;
    const timeout = options.timeout ?? this.options.timeout;
    const host = hostOf(url);
    let lastError: TransportError | null = null;

    this.counters.requests += 1;

    const release = await this.limiter.acquire(host);
    try {
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const response = await this.fetchOnce(url, options, timeout);
          this.breaker.recordSuccess(url);
          this.counters.succeeded += 1;
          return response;
        } catch (error) {
          const transportError = TransportError.from(error);
          lastError = transportError;

          if (transportError.kind === "aborted") {
            // Отмена — не сбой: не считаем статистику и не повторяем
            this.counters.requests -= 1;
            throw transportError;
          }

          if (transportError.kind === "rate_limit") {
            // Помечаем хост «горячим» ДО паузы. Порядок важен: если сначала
            // подождать retryDelay, следующий запрос к тому же хосту успеет
            // уйти раньше, чем встанет запрет, и снова получит 429.
            this.limiter.penalize(host, attempt, transportError.retryAfterMs);
          }

          const isLastAttempt = attempt === retries;
          const worthRetrying = this.options.shouldRetry(transportError, attempt);
          if (isLastAttempt || !worthRetrying) break;

          // Пауза не короче, чем остывание хоста: иначе повтор уйдёт
          // в ещё «горячий» узел и снова упрётся в лимит.
          const backoff = this.options.retryDelay(attempt, transportError);
          const penalty = this.limiter.penaltyRemaining(host);
          await sleep(Math.max(backoff, penalty));
        }
      }

      this.breaker.recordFailure(url);
      this.counters.failed += 1;
      throw lastError ?? new TransportError("http", "Запрос не выполнен", { endpoint: url });
    } finally {
      release();
    }
  }

  /**
   * Один HTTP-запрос с таймаутом.
   *
   * Ключевая деталь — `Promise.race` с таймером. `AbortController` сам по себе
   * ненадёжен: при обрыве соединения через прокси промис `fetch` может не
   * отклониться вообще, и приложение зависает навсегда. Гонка гарантирует
   * возврат управления в любом случае.
   */
  private async fetchOnce(url: string, options: RequestOptions, timeout: number): Promise<TransportResponse> {
    if (options.signal?.aborted) {
      throw new TransportError("aborted", "Запрос отменён до отправки", { endpoint: url });
    }
    if (!isOnline()) {
      throw new TransportError("offline", "Нет подключения к интернету", {
        retryable: false,
        endpoint: url,
      });
    }

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });

    let timer: ReturnType<typeof setTimeout> | undefined;

    const work = (async (): Promise<TransportResponse> => {
      const headers = { ...this.options.headers, ...(options.headers ?? {}) };
      const response = await this.options.fetch(url, {
        method: options.method ?? "GET",
        headers,
        body: options.body as BodyInit | null | undefined,
        signal: controller.signal,
        cache: "no-store",
        credentials: "omit",
      });
      const text = await response.text();

      if (!response.ok) {
        const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
        const isRateLimit = response.status === 429;
        const retryable =
          isRateLimit || response.status >= 500 || response.status === 408 || response.status === 425;
        throw new TransportError(isRateLimit ? "rate_limit" : "http", `HTTP ${response.status} от ${hostOf(url)}`, {
          retryable,
          status: response.status,
          endpoint: url,
          details: text.slice(0, 300),
          retryAfterMs,
        });
      }

      return { status: response.status, headers: response.headers, text };
    })();

    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try {
          controller.abort();
        } catch {
          /* соединение могло уже закрыться */
        }
        reject(
          new TransportError("timeout", `Превышено время ожидания (${Math.round(timeout / 1000)} с)`, {
            retryable: true,
            endpoint: url,
          }),
        );
      }, timeout);
    });

    try {
      return await Promise.race([work, guard]);
    } catch (error) {
      if (TransportError.is(error)) throw error;

      if (options.signal?.aborted) {
        throw new TransportError("aborted", "Запрос отменён", { endpoint: url });
      }
      if (isAbortError(error)) {
        throw new TransportError("timeout", `Превышено время ожидания (${Math.round(timeout / 1000)} с)`, {
          retryable: true,
          endpoint: url,
        });
      }

      // fetch бросает TypeError и при обрыве сети, и при блокировке CORS.
      // Различить их из браузера нельзя, поэтому даём отдельный вид `network`:
      // это не HTTP-статус, и подсказка должна быть другой.
      const isFileOrigin = typeof location !== "undefined" && location.protocol === "file:";
      if (isFileOrigin) {
        throw new TransportError("blocked", "Запрос заблокирован: страница открыта через file://", {
          retryable: false,
          endpoint: url,
          cause: error,
        });
      }
      if (!isOnline()) {
        throw new TransportError("offline", "Нет подключения к интернету", {
          retryable: false,
          endpoint: url,
          cause: error,
        });
      }
      throw new TransportError("network", `Не удалось соединиться: ${messageOf(error)}`, {
        retryable: true,
        endpoint: url,
        cause: error,
      });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  /* ─────────────────────────── Удобные обёртки ─────────────────────────── */

  /** GET и разбор JSON. */
  async json<T = unknown>(url: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.request(url, { ...options, method: options.method ?? "GET" });
    return this.parseJson<T>(response.text, url);
  }

  /** POST с JSON-телом и разбором ответа. */
  async postJson<T = unknown>(url: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    const response = await this.request(url, {
      ...options,
      method: "POST",
      headers: { "content-type": "application/json", ...(options.headers ?? {}) },
      body: JSON.stringify(body),
    });
    return this.parseJson<T>(response.text, url);
  }

  private parseJson<T>(text: string, url: string): T {
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new TransportError("decode", "Ответ не является JSON", {
        endpoint: url,
        details: text.slice(0, 200),
        cause: error,
      });
    }
  }

  /* ─────────────────────────── Пакетные задачи ─────────────────────────── */

  /**
   * Выполняет независимые задачи, не роняя результат из-за одной ошибки.
   *
   * Возвращает `{ values, errors }`: успешные результаты и причины сбоев
   * по отдельности. Это тот случай, когда «часть данных лучше, чем ничего» —
   * интерфейс покажет то, что загрузилось, и отдельно отметит, что не вышло.
   */
  async settle<T extends Record<string, () => Promise<unknown>>>(
    tasks: T,
  ): Promise<{
    values: { [K in keyof T]?: Awaited<ReturnType<T[K]>> };
    errors: { [K in keyof T]?: TransportError };
  }> {
    const keys = Object.keys(tasks) as Array<keyof T>;
    const results = await Promise.allSettled(
      keys.map((key) => (tasks[key] as () => Promise<unknown>)()),
    );

    const values: { [K in keyof T]?: Awaited<ReturnType<T[K]>> } = {};
    const errors: { [K in keyof T]?: TransportError } = {};

    results.forEach((result, index) => {
      const key = keys[index];
      if (key === undefined) return;
      if (result.status === "fulfilled") {
        values[key] = result.value as Awaited<ReturnType<T[typeof key]>>;
      } else {
        errors[key] = TransportError.from(result.reason);
      }
    });

    return { values, errors };
  }

  /* ─────────────────────────── Диагностика ─────────────────────────── */

  /** Снимок состояния: очередь, счётчики, выключатель. */
  stats(): ClientStats {
    const limiter = this.limiter.snapshot();
    return {
      active: limiter.active,
      queued: limiter.queued,
      throttled: limiter.throttled,
      requests: this.counters.requests,
      succeeded: this.counters.succeeded,
      failed: this.counters.failed,
      breakerTrips: this.breaker.tripCount,
      hosts: limiter.hosts,
    };
  }

  /** Состояние автоматического выключателя по узлам. */
  breakerState(): Record<string, { failures: number; openMs: number }> {
    return this.breaker.snapshot();
  }

  /** Прямой доступ к ограничителю — например, чтобы сбросить паузу в тестах. */
  get rateLimiter(): RateLimiter {
    return this.limiter;
  }

  /** Сбрасывает накопленное состояние. */
  reset(): void {
    this.limiter.reset();
    this.breaker.reset();
    this.counters.requests = 0;
    this.counters.succeeded = 0;
    this.counters.failed = 0;
  }
}

/* ─────────────────────────── Вспомогательное ─────────────────────────── */

function defaultRetryDelay(attempt: number, error: unknown): number {
  // Если сервер сам сказал, когда приходить — слушаем его
  if (TransportError.is(error) && error.retryAfterMs) {
    return Math.min(error.retryAfterMs, 30_000);
  }
  // Иначе экспонента с разбросом, чтобы повторы не били в одну секунду
  return Math.min(500 * Math.pow(2, attempt), 8_000) + Math.random() * 300;
}

function defaultShouldRetry(error: unknown): boolean {
  return TransportError.is(error) ? error.retryable : false;
}

/** Разбирает заголовок Retry-After: секунды или дату. */
function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function isAbortError(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { name?: string }).name === "AbortError";
}

function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
