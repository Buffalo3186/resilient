import type { LimiterOptions } from "./types.ts";

/** Итоговое состояние ограничителя. */
interface LimiterState {
  active: number;
  queue: Array<() => void>;
  hostLast: Map<string, number>;
  hostPenalty: Map<string, number>;
  throttled: number;
}

const DEFAULTS: Required<LimiterOptions> = {
  maxConcurrent: 3,
  hostIntervalMs: 130,
  rateLimitPauseMs: 2200,
};

/**
 * Ограничитель нагрузки на внешние сервисы.
 *
 * Решает три задачи, из-за которых интеграции обычно и ломаются:
 *
 *  1. **Параллелизм.** Публичные API считают одновременные соединения и
 *     отдают 429 или просто рвут связь. Здесь не больше `maxConcurrent`
 *     запросов в любой момент, остальные ждут в очереди.
 *
 *  2. **Частота к хосту.** Даже последовательные запросы, ушедшие подряд,
 *     выглядят для сервера как всплеск. Между запросами к одному хосту
 *     выдерживается пауза.
 *
 *  3. **Остывание после 429.** Получив лимит, хост помечается «горячим»,
 *     и следующие запросы к нему ждут. Экспоненциально дольше с каждой
 *     следующей ошибкой.
 *
 * Один экземпляр ограничителя уживается с несколькими независимыми
 * клиентами: состояние общее, поэтому два клиента к одному хосту
 * не удвоят нагрузку.
 */
export class RateLimiter {
  private readonly options: Required<LimiterOptions>;
  private readonly state: LimiterState = {
    active: 0,
    queue: [],
    hostLast: new Map(),
    hostPenalty: new Map(),
    throttled: 0,
  };

  constructor(options: LimiterOptions = {}) {
    this.options = { ...DEFAULTS, ...options };
  }

  /** Занимает слот. Возвращает функцию освобождения. */
  async acquire(host: string): Promise<() => void> {
    if (this.state.active >= this.options.maxConcurrent) {
      this.state.throttled += 1;
      await new Promise<void>((resolve) => this.state.queue.push(resolve));
    } else {
      this.state.active += 1;
    }

    // Слот занят — теперь ждём своей очереди по частоте к этому хосту
    await this.waitForHost(host);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }

  /** Ждёт, пока хост перестанет быть «горячим» и пройдёт интервал. */
  private async waitForHost(host: string): Promise<void> {
    for (;;) {
      const now = Date.now();
      const penaltyUntil = this.state.hostPenalty.get(host) ?? 0;
      if (now < penaltyUntil) {
        await sleep(Math.min(penaltyUntil - now, 5000));
        continue;
      }
      const last = this.state.hostLast.get(host) ?? 0;
      const wait = this.options.hostIntervalMs - (now - last);
      if (wait > 0) {
        await sleep(wait);
        continue;
      }
      this.state.hostLast.set(host, Date.now());
      return;
    }
  }

  private release(): void {
    const next = this.state.queue.shift();
    if (next) {
      // Слот переходит следующему ожидающему, счётчик не меняется
      next();
    } else {
      this.state.active -= 1;
    }
  }

  /**
   * Помечает хост «горячим» после ответа 429.
   *
   * @param host     хост, который ограничил запросы
   * @param attempt  номер попытки: каждая следующая пауза вдвое длиннее
   * @param explicit явная пауза из заголовка Retry-After
   */
  penalize(host: string, attempt = 0, explicit?: number): void {
    const base = explicit ?? this.options.rateLimitPauseMs * Math.pow(2, attempt);
    const until = Date.now() + Math.min(base, 60_000);
    const current = this.state.hostPenalty.get(host) ?? 0;
    if (until > current) this.state.hostPenalty.set(host, until);
  }

  /** Сколько миллисекунд хост ещё будет «горячим». */
  penaltyRemaining(host: string): number {
    return Math.max(0, (this.state.hostPenalty.get(host) ?? 0) - Date.now());
  }

  /** Сбрасывает состояние — полезно в тестах и при смене конфигурации. */
  reset(): void {
    const queued = this.state.queue.splice(0);
    queued.forEach((resolve) => resolve());
    this.state.active = 0;
    this.state.hostLast.clear();
    this.state.hostPenalty.clear();
    this.state.throttled = 0;
  }

  /** Снимок для диагностики. */
  snapshot(): { active: number; queued: number; throttled: number; hosts: Record<string, number> } {
    const hosts: Record<string, number> = {};
    this.state.hostLast.forEach((value, key) => {
      hosts[key] = value;
    });
    return {
      active: this.state.active,
      queued: this.state.queue.length,
      throttled: this.state.throttled,
      hosts,
    };
  }

  /** Текущие настройки — нужны клиенту, чтобы строить график повторов. */
  get settings(): Required<LimiterOptions> {
    return this.options;
  }
}

/**
 * Автоматический выключатель для отдельного узла.
 *
 * Если узел падает подряд несколько раз, он отключается на время: нет смысла
 * ждать таймаут от заведомо мёртвого адреса, когда есть резервный. Через
 * `openMs` узел снова считается живым и получает шанс.
 */
export class CircuitBreaker {
  private readonly failuresBeforeOpen: number;
  private readonly openMs: number;
  private readonly states = new Map<string, { failures: number; openUntil: number }>();
  private trips = 0;

  constructor(options: { failuresBeforeOpen?: number; openMs?: number } = {}) {
    this.failuresBeforeOpen = options.failuresBeforeOpen ?? 5;
    this.openMs = options.openMs ?? 30_000;
  }

  /** Открыт ли выключатель: если да, к узлу сейчас не идём. */
  isOpen(endpoint: string): boolean {
    const state = this.states.get(endpoint);
    if (!state || state.openUntil === 0) return false;
    if (Date.now() >= state.openUntil) {
      // Время вышло — даём узлу вторую попытку
      this.states.delete(endpoint);
      return false;
    }
    return true;
  }

  /** Сколько миллисекунд узел ещё отключён. */
  openRemaining(endpoint: string): number {
    const state = this.states.get(endpoint);
    if (!state || state.openUntil === 0) return 0;
    return Math.max(0, state.openUntil - Date.now());
  }

  /** Успешный запрос полностью сбрасывает счётчик сбоев. */
  recordSuccess(endpoint: string): void {
    this.states.delete(endpoint);
  }

  /** Сбой: после порога узел отключается. Возвращает true, если открылся. */
  recordFailure(endpoint: string): boolean {
    const state = this.states.get(endpoint) ?? { failures: 0, openUntil: 0 };
    state.failures += 1;
    if (state.failures >= this.failuresBeforeOpen) {
      state.openUntil = Date.now() + this.openMs;
      this.trips += 1;
      this.states.set(endpoint, state);
      return true;
    }
    this.states.set(endpoint, state);
    return false;
  }

  /** Сколько раз выключатель срабатывал. */
  get tripCount(): number {
    return this.trips;
  }

  /** Текущее состояние всех известных узлов. */
  snapshot(): Record<string, { failures: number; openMs: number }> {
    const out: Record<string, { failures: number; openMs: number }> = {};
    this.states.forEach((state, key) => {
      out[key] = { failures: state.failures, openMs: this.openRemaining(key) };
    });
    return out;
  }

  reset(): void {
    this.states.clear();
    this.trips = 0;
  }
}

/** Пауза. Вынесена отдельно, чтобы её можно было подменить в тестах. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Хост из URL. Возвращает понятную заглушку, если URL битый —
 * ограничитель не должен падать из-за мусорного адреса.
 */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 60);
  }
}
