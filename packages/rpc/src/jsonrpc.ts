import { ResilientClient } from "./client.ts";
import { TransportError } from "./errors.ts";
import { sleep } from "./limits.ts";
import type { BatchItem, ResilientClientOptions } from "./types.ts";

/** Один вызов JSON-RPC. */
export interface RpcCall {
  method: string;
  params?: unknown[];
}

interface JsonRpcSuccess<T> {
  jsonrpc: "2.0";
  id: number | string;
  result: T;
}

interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: number | string | null;
  error: { code: number; message: string; data?: unknown };
}

type JsonRpcResponse<T> = JsonRpcSuccess<T> | JsonRpcFailure;

/** Настройки JSON-RPC клиента. */
export interface JsonRpcClientOptions extends ResilientClientOptions {
  /** Один адрес или список: запросы уходят по порядку, пока какой-нибудь не ответит. */
  endpoints: string | string[];
  /** Сколько полных проходов по списку узлов делать. По умолчанию 1. */
  passes?: number;
  /**
   * Разрешено ли переключаться на другой узел при ошибке уровня JSON-RPC.
   * По умолчанию false: ошибка вида «неверный параметр» повторится и на
   * резервном узле, а вот сбой соединения — нет.
   */
  failoverOnRpcError?: boolean;
  /**
   * Готовый транспорт. Если передан, он используется вместо создания нового.
   *
   * Нужен, когда несколько клиентов к разным сетям должны делить один
   * ограничитель нагрузки и одну статистику: у публичных узлов общий лимит,
   * и общий счётчик честнее показывает реальную нагрузку.
   */
  transport?: ResilientClient;
}

/**
 * JSON-RPC клиент с переключением между узлами.
 *
 * Главная идея — порядок обхода. Сначала каждый узел пробуется **по одному
 * разу**: если первый адрес мёртв, мы не ждём три его таймаута, а сразу идём
 * к резервному. Повторы включаются только после того, как не ответил никто.
 *
 * Плюс пакетный режим: несколько вызовов уходят одним HTTP-запросом. Это
 * экономит лимит (серверы считают запросы, а не методы) и обходит странности
 * прокси, которые рвут серию коротких соединений к одному хосту.
 *
 * Пример:
 * ```ts
 * const rpc = new JsonRpcClient({
 *   endpoints: ["https://node-a.example.com", "https://node-b.example.com"],
 * });
 * const block = await rpc.call<string>("eth_blockNumber");
 * ```
 */
export class JsonRpcClient {
  /** Базовый транспорт: его же можно использовать для обычных HTTP-запросов. */
  readonly transport: ResilientClient;
  private readonly endpoints: string[];
  private readonly passes: number;
  private readonly failoverOnRpcError: boolean;
  private nextId = 1;

  constructor(options: JsonRpcClientOptions) {
    const { endpoints, passes, failoverOnRpcError, transport, ...transportOptions } = options;
    const list = Array.isArray(endpoints) ? endpoints : [endpoints];
    if (!list.length) {
      throw new TransportError("http", "Не передан ни один адрес узла", { retryable: false });
    }
    this.endpoints = list;
    this.passes = passes ?? 1;
    this.failoverOnRpcError = failoverOnRpcError ?? false;
    // Общий транспорт важнее собственных настроек: если он передан,
    // ограничитель и счётчики должны быть общими для всех клиентов.
    this.transport = transport ?? new ResilientClient(transportOptions);
  }

  /** Список узлов в порядке обхода. */
  get urls(): readonly string[] {
    return this.endpoints;
  }

  /**
   * Одиночный вызов. Перебирает узлы, пока какой-нибудь не ответит.
   */
  async call<T = unknown>(method: string, params: unknown[] = [], options: { timeout?: number } = {}): Promise<T> {
    let lastError: unknown = null;

    for (let pass = 0; pass < Math.max(1, this.passes); pass++) {
      for (const endpoint of this.endpoints) {
        try {
          return await this.callOnce<T>(endpoint, method, params, options.timeout);
        } catch (error) {
          lastError = error;
          if (!this.shouldFailover(error)) throw error;
        }
      }
    }

    throw this.wrapLastError(lastError, method);
  }

  private async callOnce<T>(
    endpoint: string,
    method: string,
    params: unknown[],
    timeout?: number,
  ): Promise<T> {
    const payload = {
      jsonrpc: "2.0" as const,
      id: this.nextId++,
      method,
      params,
    };
    const data = await this.transport.postJson<JsonRpcResponse<T>>(endpoint, payload, { timeout });

    if (isFailure(data)) {
      throw new TransportError("rpc", `RPC ${method}: ${data.error.message}`, {
        endpoint,
        retryable: false,
        details: data.error.message,
        status: data.error.code,
      });
    }
    if (!isSuccess(data)) {
      throw new TransportError("decode", `RPC ${method}: в ответе нет поля result`, { endpoint });
    }
    return data.result;
  }

  /**
   * Пакетный вызов: все методы уходят одним HTTP-запросом.
   *
   * Возвращает массив в порядке переданных вызовов. Ошибка отдельного метода
   * не роняет остальные — она приходит как `{ error }` на своей позиции.
   */
  async batch(calls: RpcCall[], options: { timeout?: number } = {}): Promise<Array<BatchItem>> {
    if (!calls.length) return [];

    let lastError: unknown = null;

    for (let pass = 0; pass < Math.max(1, this.passes); pass++) {
      for (const endpoint of this.endpoints) {
        try {
          return await this.batchOnce(endpoint, calls, options.timeout);
        } catch (error) {
          lastError = error;
          if (!this.shouldFailover(error)) throw error;
        }
      }
    }

    throw this.wrapLastError(lastError, `${calls.length} вызовов`);
  }

  private async batchOnce(
    endpoint: string,
    calls: RpcCall[],
    timeout?: number,
  ): Promise<Array<BatchItem>> {
    const payload = calls.map((call, index) => ({
      jsonrpc: "2.0" as const,
      id: index + 1,
      method: call.method,
      params: call.params ?? [],
    }));

    const data = await this.transport.postJson<unknown>(endpoint, payload, { timeout });

    if (!Array.isArray(data)) {
      throw new TransportError("decode", "Узел не поддержал пакетный запрос", { endpoint });
    }

    const byId = new Map<number | string, JsonRpcResponse<unknown>>();
    for (const entry of data as Array<JsonRpcResponse<unknown>>) {
      // Ответ на конкретный вызов всегда имеет числовой id: мы их сами проставили.
      // null приходит только у ошибок разбора всего пакета — такие пропускаем.
      if (entry && typeof entry === "object" && "id" in entry && entry.id !== null) {
        byId.set(entry.id, entry);
      }
    }

    return calls.map((call, index): BatchItem => {
      const entry = byId.get(index + 1);
      if (!entry) {
        return { error: new TransportError("decode", `Нет ответа на вызов ${call.method}`, { endpoint }) };
      }
      if (isFailure(entry)) {
        return {
          error: new TransportError("rpc", `RPC ${call.method}: ${entry.error.message}`, {
            endpoint,
            details: entry.error.message,
            status: entry.error.code,
          }),
        };
      }
      if (!isSuccess(entry)) {
        return { error: new TransportError("decode", `Вызов ${call.method}: нет поля result`, { endpoint }) };
      }
      return { value: entry.result };
    });
  }

  /** Снимок состояния транспорта. */
  stats() {
    return this.transport.stats();
  }

  reset(): void {
    this.transport.reset();
  }

  /**
   * Стоит ли пробовать следующий узел.
   *
   * Сетевые сбои — да. Ошибка уровня JSON-RPC (неверный параметр, отказ
   * контракта) повторится на любом узле, поэтому по умолчанию не приводит
   * к перебору адресов: это только тратит лимит.
   */
  private shouldFailover(error: unknown): boolean {
    if (!TransportError.is(error)) return false;
    if (error.kind === "rpc") return this.failoverOnRpcError;
    if (error.kind === "aborted") return false;
    return true;
  }

  private wrapLastError(error: unknown, what: string): TransportError {
    if (TransportError.is(error)) return error;
    return new TransportError("http", `Все узлы недоступны (${what})`, { endpoint: this.endpoints[0] });
  }
}

/* ─────────────────────────── Вспомогательное ─────────────────────────── */

function isFailure(value: unknown): value is JsonRpcFailure {
  return !!value && typeof value === "object" && "error" in value && !!(value as JsonRpcFailure).error;
}

function isSuccess<T>(value: unknown): value is JsonRpcSuccess<T> {
  return !!value && typeof value === "object" && "result" in value;
}

/**
 * Ждёт, пока условие станет истинным — например, подтверждения транзакции.
 *
 * Именно этот цикл чаще всего пишут руками и потом забывают про таймаут.
 * Здесь он ограничен по времени и умеет прекращаться по сигналу отмены.
 */
export async function poll<T>(
  check: () => Promise<T | null | undefined>,
  options: {
    /** Общее время ожидания, мс. По умолчанию 60000. */
    timeoutMs?: number;
    /** Пауза между проверками, мс. По умолчанию 2000. */
    intervalMs?: number;
    /** Сигнал отмены. */
    signal?: AbortSignal;
    /** Получает результат проверки; верните ошибку, чтобы прервать ожидание. */
    onTick?: (value: T) => void;
  } = {},
): Promise<T | null> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const intervalMs = options.intervalMs ?? 2_000;
  const started = Date.now();

  while (Date.now() - started < timeoutMs) {
    if (options.signal?.aborted) {
      throw new TransportError("aborted", "Ожидание отменено", { retryable: false });
    }
    const value = await check();
    if (value !== null && value !== undefined) {
      options.onTick?.(value);
      return value;
    }
    await sleep(intervalMs);
  }
  return null;
}
