/**
 * Публичные типы транспорта.
 *
 * Здесь описан весь словарь ошибок и настроек. Потребитель библиотеки
 * импортирует эти типы и получает автодополнение по `kind` — именно по нему
 * интерфейс решает, что показать пользователю и стоит ли повторять запрос.
 */

/**
 * Машиночитаемая причина сбоя.
 *
 * - `offline`         — браузер сообщает, что сети нет (navigator.onLine === false)
 * - `network`         — соединение не установилось: DNS, обрыв, блокировка CORS
 * - `timeout`         — запрос не уложился в отведённое время
 * - `rate_limit`      — сервер ответил 429
 * - `http`            — сервер ответил статусом ошибки (4xx/5xx)
 * - `rpc`             — сервер вернул корректный HTTP, но ошибку в теле
 * - `decode`          — ответ не разобран (не JSON, нет ожидаемых полей)
 * - `blocked`         — запрос заблокирован браузером (страница открыта через file://)
 * - `aborted`         — запрос отменён вызывающим кодом через AbortSignal
 * - `circuit_open`    — узел временно отключён после серии сбоев
 */
export type ErrorKind =
  | "offline"
  | "network"
  | "timeout"
  | "rate_limit"
  | "http"
  | "rpc"
  | "decode"
  | "blocked"
  | "aborted"
  | "circuit_open";

/** Параметры ошибки транспорта. */
export interface TransportErrorOptions {
  /** Имеет ли смысл повторить запрос. */
  retryable?: boolean;
  /** HTTP-статус, если он был. */
  status?: number;
  /** Адрес, на котором произошёл сбой. */
  endpoint?: string;
  /** Исходная ошибка (fetch, JSON.parse и т.п.). */
  cause?: unknown;
  /** Дополнительные сведения: текст от сервера, тело ответа. */
  details?: string;
  /** Через сколько миллисекунд имеет смысл повторить (из заголовка Retry-After). */
  retryAfterMs?: number;
}

/** Ответ транспорта в сыром виде. */
export interface TransportResponse {
  status: number;
  headers: Headers;
  text: string;
}

/** Опции одного HTTP-запроса. */
export interface RequestOptions {
  /** HTTP-метод. По умолчанию GET. */
  method?: string;
  /** Заголовки запроса. */
  headers?: Record<string, string>;
  /** Тело запроса. */
  body?: string | BodyInit | null;
  /** Таймаут в миллисекундах. */
  timeout?: number;
  /** Число повторов после первой неудачной попытки. */
  retries?: number;
  /** Внешний сигнал отмены. */
  signal?: AbortSignal;
}

/** Настройки ограничителя нагрузки. */
export interface LimiterOptions {
  /** Максимум одновременных запросов. По умолчанию 3. */
  maxConcurrent?: number;
  /** Минимальный интервал между запросами к одному хосту, мс. По умолчанию 130. */
  hostIntervalMs?: number;
  /** Базовая пауза для хоста после ответа 429, мс. По умолчанию 2200. */
  rateLimitPauseMs?: number;
}

/** Настройки автоматического выключателя (circuit breaker). */
export interface BreakerOptions {
  /** Сколько сбоев подряд переводят узел в отключённое состояние. По умолчанию 5. */
  failuresBeforeOpen?: number;
  /** Сколько миллисекунд узел остаётся отключённым. По умолчанию 30000. */
  openMs?: number;
}

/** Общие настройки клиента. */
export interface ResilientClientOptions extends LimiterOptions, BreakerOptions {
  /** Реализация fetch. По умолчанию глобальный fetch. */
  fetch?: typeof fetch;
  /** Базовый таймаут для всех запросов, мс. По умолчанию 15000. */
  timeout?: number;
  /** Базовое число повторов. По умолчанию 2. */
  retries?: number;
  /** Общие заголовки для всех запросов. */
  headers?: Record<string, string>;
  /**
   * Задержка перед повтором: получает номер попытки (с нуля) и ошибку.
   * По умолчанию — экспоненциальная с разбросом.
   */
  retryDelay?: (attempt: number, error: unknown) => number;
  /**
   * Решение о повторе. По умолчанию повторяются только retryable-ошибки.
   */
  shouldRetry?: (error: unknown, attempt: number) => boolean;
}

/** Результат пакетного вызова: либо значение, либо ошибка этого вызова. */
export type BatchItem<T = unknown> =
  | { value: T; error?: undefined }
  | { value?: undefined; error: unknown };

/** Состояние одного узла в выключателе. */
export interface BreakerState {
  failures: number;
  openUntil: number;
}

/** Снимок состояния клиента — для диагностики и метрик. */
export interface ClientStats {
  /** Запросов выполняется прямо сейчас. */
  active: number;
  /** Запросов ждут очереди. */
  queued: number;
  /** Столько раз запросы упирались в ограничитель. */
  throttled: number;
  /** Всего выполнено запросов. */
  requests: number;
  /** Из них успешных. */
  succeeded: number;
  /** Из них с ошибкой. */
  failed: number;
  /** Сколько раз сработал автоматический выключатель. */
  breakerTrips: number;
  /** Хосты и время их последнего запроса. */
  hosts: Record<string, number>;
}
