/**
 * @resilient-labs/chains — адаптеры блокчейнов с единым интерфейсом.
 *
 * Одинаково читает балансы, историю и комиссии из EVM-сетей, Solana и TRON.
 * Особенности каждой сети спрятаны внутри: наружу выходит `Portfolio`,
 * `HistoryItem` и `FeeEstimate`.
 *
 * ```ts
 * import { ChainClient, TESTNETS } from "@resilient-labs/chains";
 *
 * const client = new ChainClient();
 * const portfolio = await client.portfolio(TESTNETS[0], "0xd8dA…6045");
 * console.log(portfolio.assets.map((a) => `${a.symbol}: ${a.formatted}`));
 * ```
 */

import { JsonRpcClient } from "@resilient-labs/rpc";

import { evmAdapter, solanaAdapter, tronAdapter } from "./adapters.ts";
import { TESTNETS } from "./networks.ts";
import type { ChainConfig, HistoryItem, Portfolio } from "./types.ts";

/** Адаптер умеет читать портфель и историю для своего семейства сетей. */
interface Adapter {
  kind: string;
  fetchPortfolio(
    chain: ChainConfig,
    address: string,
    transport?: JsonRpcClient["transport"],
  ): Promise<Portfolio>;
  fetchHistory(
    chain: ChainConfig,
    address: string,
    limit: number,
    client: JsonRpcClient,
  ): Promise<HistoryItem[]>;
}

const ADAPTERS: Record<string, Adapter> = {
  evm: evmAdapter as Adapter,
  solana: solanaAdapter as Adapter,
  tron: tronAdapter as Adapter,
};

/** Ошибка неподдерживаемой сети. */
export class UnsupportedChainError extends Error {
  constructor(kind: string) {
    super(`Семейство сетей «${kind}» не поддерживается`);
    this.name = "UnsupportedChainError";
  }
}

/** Настройки клиента сетей. */
export interface ChainClientOptions {
  /** Таймаут запроса по умолчанию. */
  timeout?: number;
  /** Максимум одновременных запросов. */
  maxConcurrent?: number;
  /** Пауза между запросами к одному узлу. */
  hostIntervalMs?: number;
  /**
   * Своя реализация fetch.
   *
   * Нужна в трёх случаях: тесты с записанными ответами, работа через прокси
   * и логирование запросов. Без неё адаптеры можно проверить только походом
   * в настоящую сеть, а такой тест не воспроизводит редкие ответы узлов.
   */
  fetch?: typeof fetch;
}

/**
 * Единая точка входа для работы с сетями.
 *
 * Класс держит внутри один транспорт и раздаёт его адаптерам, поэтому
 * ограничитель частоты и повторы общие для всех запросов: два обращения
 * к одному узлу не удвоят нагрузку.
 */
export class ChainClient {
  /** Общий транспорт. Можно использовать и напрямую для своих запросов. */
  readonly transport: JsonRpcClient;

  constructor(options: ChainClientOptions = {}) {
    this.transport = new JsonRpcClient({
      endpoints: ["https://transport.invalid"],
      timeout: options.timeout ?? 15_000,
      retries: 0,
      maxConcurrent: options.maxConcurrent ?? 3,
      hostIntervalMs: options.hostIntervalMs ?? 130,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  /** Читает портфель по одной сети. */
  async portfolio(chain: ChainConfig, address: string): Promise<Portfolio> {
    const adapter = ADAPTERS[chain.kind];
    if (!adapter) throw new UnsupportedChainError(chain.kind);
    // Общий транспорт передаём внутрь: так ограничитель частоты и счётчики
    // у всех сетей одни, а не по экземпляру на сеть.
    return adapter.fetchPortfolio(chain, address, this.transport.transport);
  }

  /**
   * Читает портфели по нескольким сетям.
   *
   * Сети обрабатываются последовательно: у публичных узлов общий лимит,
   * и параллельный обход трёх сетей приводит к 429. Если сеть упала,
   * остальные всё равно загрузятся — ошибка возвращается рядом с данными.
   */
  async portfolios(
    chains: ChainConfig[],
    addresses: Record<string, string>,
  ): Promise<{
    portfolios: Portfolio[];
    errors: Array<{ chain: ChainConfig; error: unknown }>;
  }> {
    const portfolios: Portfolio[] = [];
    const errors: Array<{ chain: ChainConfig; error: unknown }> = [];

    for (const chain of chains) {
      const address = addresses[chain.id];
      if (!address) {
        errors.push({ chain, error: new Error(`Не указан адрес для сети ${chain.name}`) });
        continue;
      }
      try {
        portfolios.push(await this.portfolio(chain, address));
      } catch (error) {
        errors.push({ chain, error });
      }
    }

    return { portfolios, errors };
  }

  /** Читает историю операций по сети. */
  async history(chain: ChainConfig, address: string, limit = 15): Promise<HistoryItem[]> {
    const adapter = ADAPTERS[chain.kind];
    if (!adapter) throw new UnsupportedChainError(chain.kind);
    return adapter.fetchHistory(chain, address, limit, this.transport);
  }

  /** Снимок состояния транспорта: очередь, счётчики, состояние узлов. */
  stats() {
    return this.transport.stats();
  }
}

export { TESTNETS, sepolia, solanaDevnet, tronNile } from "./networks.ts";
export { evmAdapter, solanaAdapter, tronAdapter, describeSolanaError, makeAsset } from "./adapters.ts";
export {
  base58Decode,
  base58Encode,
  bytesToHex,
  hexToBytes,
  keccak256,
  sha256,
  toChecksumAddress,
  tronFromHex41,
  tronToHex41,
  utf8Bytes,
  validateAddress,
} from "./address.ts";
export {
  addUnits,
  compareUnits,
  formatUnits,
  fromHexQuantity,
  parseUnits,
  toBigInt,
  toHexQuantity,
} from "./units.ts";
export type {
  AddressCheck,
  Asset,
  AssetFailure,
  ChainConfig,
  ChainKind,
  Direction,
  FeeEstimate,
  HistoryItem,
  Portfolio,
  PriceInfo,
  TokenSpec,
  TxStatus,
} from "./types.ts";
