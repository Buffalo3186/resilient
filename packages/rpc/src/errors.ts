import type { ErrorKind, TransportErrorOptions } from "./types.ts";

/**
 * Единая ошибка транспорта.
 *
 * Отличается от обычного Error тремя полями, ради которых всё и затевалось:
 *   - `kind`      — машиночитаемая причина, по ней интерфейс выбирает текст;
 *   - `retryable` — можно ли повторить запрос (решает транспорт, не вызывающий);
 *   - `hint`      — готовое человеческое объяснение, что делать дальше.
 *
 * Благодаря `kind` потребитель пишет `switch (error.kind)`, а не разбирает
 * тексты сообщений и коды ошибок каждого сервера.
 */
export class TransportError extends Error {
  /** Машиночитаемая причина сбоя. */
  readonly kind: ErrorKind;
  /** Имеет ли смысл повторить запрос. */
  readonly retryable: boolean;
  /** HTTP-статус, если он был. */
  readonly status?: number;
  /** Адрес, на котором произошёл сбой. */
  readonly endpoint?: string;
  /** Дополнительные сведения от сервера. */
  readonly details?: string;
  /** Подсказка из заголовка Retry-After, если сервер её прислал. */
  readonly retryAfterMs?: number;

  constructor(kind: ErrorKind, message: string, options: TransportErrorOptions = {}) {
    super(message);
    this.name = "TransportError";
    this.kind = kind;
    this.retryable = options.retryable === true;
    this.status = options.status;
    this.endpoint = options.endpoint;
    this.details = options.details;
    this.retryAfterMs = options.retryAfterMs;
    if (options.cause !== undefined) {
      // Поле cause стандартно для Error в ES2022, но выставляем явно для совместимости
      (this as { cause?: unknown }).cause = options.cause;
    }
  }

  /**
   * Что делать пользователю. Готовый текст — чтобы каждый потребитель
   * не писал свой словарь для одних и тех же девяти случаев.
   */
  get hint(): string {
    switch (this.kind) {
      case "offline":
        return "Нет подключения к интернету. Проверьте сеть и повторите.";
      case "network":
        return "Не удалось соединиться с сервером. Он может быть недоступен, либо запрос блокирует браузер (CORS).";
      case "timeout":
        return this.retryAfterMs
          ? `Сервер не ответил вовремя. Повтор через ${Math.ceil(this.retryAfterMs / 1000)} с.`
          : "Сервер не ответил вовремя. Обычно помогает повтор.";
      case "rate_limit":
        return this.retryAfterMs
          ? `Слишком много запросов. Лимит восстановится через ${Math.ceil(this.retryAfterMs / 1000)} с.`
          : "Слишком много запросов. Подождите несколько секунд.";
      case "http":
        return this.status && this.status >= 500
          ? `Сервер вернул ошибку ${this.status}. Он временно недоступен — попробуйте другой узел.`
          : `Сервер вернул ошибку ${this.status ?? "?"}. Повтор вряд ли поможет.`;
      case "rpc":
        return this.details || "Сервер отклонил запрос.";
      case "decode":
        return "Ответ сервера не удалось разобрать. Возможно, изменился формат API.";
      case "blocked":
        return "Запрос заблокирован браузером. Чаще всего это CORS или открытие страницы через file://.";
      case "aborted":
        return "Запрос отменён.";
      case "circuit_open":
        return "Узел временно отключён после серии сбоев. Запрос уйдёт на резервный.";
      default:
        return "Не удалось выполнить запрос.";
    }
  }

  /** Короткое описание для логов: `timeout · https://host · текст`. */
  override toString(): string {
    const parts: string[] = [this.kind];
    if (this.endpoint) {
      try {
        parts.push(new URL(this.endpoint).host);
      } catch {
        parts.push(this.endpoint);
      }
    }
    parts.push(this.message);
    return parts.join(" · ");
  }

  /** Приводит любой выброшенный объект к TransportError. */
  static from(error: unknown, fallbackKind: ErrorKind = "http"): TransportError {
    if (error instanceof TransportError) return error;
    const message =
      error instanceof Error ? error.message : typeof error === "string" ? error : "Неизвестная ошибка";
    return new TransportError(fallbackKind, message, { cause: error });
  }

  /** Является ли объект ошибкой транспорта. */
  static is(error: unknown): error is TransportError {
    return error instanceof TransportError;
  }
}
