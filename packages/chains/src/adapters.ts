/**
 * Адаптеры блокчейнов: EVM, Solana, TRON.
 *
 * Каждый адаптер знает особенности своей сети и приводит ответ к общему виду
 * (`Portfolio`, `HistoryItem`, `FeeEstimate`). Выше по стеку уже неважно,
 * что у TRON адрес в base58, а у Solana комиссия в лампортах.
 *
 * Общий принцип: **портфель забирается одним запросом**. Публичные узлы
 * считают лимит по HTTP-запросам, а не по методам, поэтому шесть отдельных
 * вызовов подряд превращаются в 429. Пакетный режим решает это, а заодно
 * отдаёт согласованный снимок: все значения из одного состояния блокчейна.
 */

import { JsonRpcClient } from "@resilient-labs/rpc";
import { TransportError } from "@resilient-labs/rpc";

import { tronFromHex41, tronToHex41 } from "./address.ts";
import { formatUnits, fromHexQuantity } from "./units.ts";
import type {
  Asset,
  AssetFailure,
  ChainConfig,
  FeeEstimate,
  HistoryItem,
  Portfolio,
  TokenSpec,
} from "./types.ts";

/* ─────────────────────────── Общие помощники ─────────────────────────── */

/** Собирает объект актива в едином виде. */
export function makeAsset(
  chain: ChainConfig,
  raw: bigint,
  extra: Partial<Asset> & { decimals?: number; symbol?: string; name?: string },
): Asset {
  const decimals = extra.decimals ?? chain.decimals;
  return {
    chainId: chain.id,
    chainName: chain.name,
    symbol: extra.symbol ?? chain.symbol,
    name: extra.name ?? chain.name,
    decimals,
    raw: raw.toString(),
    formatted: formatUnits(raw, decimals),
    isNative: extra.isNative ?? false,
    color: chain.color,
    ...(extra.contract !== undefined ? { contract: extra.contract } : {}),
    ...(extra.stable !== undefined ? { stable: extra.stable } : {}),
    ...(extra.coingeckoId !== undefined ? { coingeckoId: extra.coingeckoId } : {}),
    ...(extra.activated !== undefined ? { activated: extra.activated } : {}),
  };
}

/** Ошибка одного актива не должна ронять весь портфель. */
function toFailure(what: string, error: unknown): AssetFailure {
  return { what, error: TransportError.from(error, "network") };
}

/**
 * Клиенты к узлам, сгруппированные по транспорту.
 *
 * Ключ — сам транспорт, а не только список адресов. Иначе два независимых
 * `ChainClient` разделили бы один кэшированный клиент, и второй молча
 * работал бы через ограничитель первого: настройки бы не применились,
 * а статистика перемешалась бы.
 */
const clientPools = new WeakMap<object, Map<string, JsonRpcClient>>();

function rpcFor(chain: ChainConfig, transport?: ResilientTransport): JsonRpcClient {
  const poolKey: object = transport ?? DEFAULT_POOL;
  let pool = clientPools.get(poolKey);
  if (!pool) {
    pool = new Map<string, JsonRpcClient>();
    clientPools.set(poolKey, pool);
  }

  const key = chain.rpc.join(",");
  let client = pool.get(key);
  if (!client) {
    client = new JsonRpcClient({
      endpoints: chain.rpc,
      timeout: 15_000,
      retries: 0,
      maxConcurrent: 3,
      hostIntervalMs: 130,
      ...(transport ? { transport } : {}),
    });
    pool.set(key, client);
  }
  return client;
}

/** Общий пул для вызовов без явного транспорта. */
const DEFAULT_POOL: object = { name: "default" };

/** Транспорт, который можно передать адаптерам снаружи. */
export type ResilientTransport = JsonRpcClient["transport"];

/* ═══════════════════════════ EVM ═══════════════════════════ */

/** Сигнатуры методов ERC-20, которые нам нужны. */
const ERC20_BALANCE_OF = "0x70a08231";
const ERC20_DECIMALS = "0x313ce567";
const ERC20_SYMBOL = "0x95d89b41";

/** Дополняет адрес нулями слева до 32 байт — формат аргумента ABI. */
function padAddress(address: string): string {
  return address.replace(/^0x/, "").toLowerCase().padStart(64, "0");
}

/**
 * EVM-адаптер: Ethereum и совместимые сети.
 *
 * Портфель забирается одним пакетным запросом: баланс, цена газа, номер блока
 * и балансы всех ERC-20.
 */
export const evmAdapter = {
  kind: "evm" as const,

  /** Портфель одним пакетным запросом. */
  async fetchPortfolio(
    chain: ChainConfig,
    address: string,
    transport?: JsonRpcClient["transport"],
  ): Promise<Portfolio> {
    const rpc = rpcFor(chain, transport);

    const calls = [
      { method: "eth_getBalance", params: [address, "latest"] },
      { method: "eth_gasPrice", params: [] },
      { method: "eth_blockNumber", params: [] },
      ...chain.tokens.map((token) => ({
        method: "eth_call",
        params: [{ to: token.address, data: `${ERC20_BALANCE_OF}${padAddress(address)}` }, "latest"],
      })),
    ];

    const results = await rpc.batch(calls);
    const assets: Asset[] = [];
    const failures: AssetFailure[] = [];
    let fee: FeeEstimate | null = null;
    let feeError: unknown = null;

    // 1. Нативный баланс
    const nativeResult = results[0];
    if (nativeResult && nativeResult.value !== undefined) {
      assets.push(
        makeAsset(chain, fromHexQuantity(String(nativeResult.value)), {
          isNative: true,
          ...(chain.coingeckoId ? { coingeckoId: chain.coingeckoId } : {}),
        }),
      );
    } else {
      failures.push(toFailure(`Баланс ${chain.symbol}`, nativeResult?.error));
    }

    // 2. Комиссия
    const gasResult = results[1];
    if (gasResult && gasResult.value !== undefined) {
      const gasPrice = fromHexQuantity(String(gasResult.value));
      const blockResult = results[2];
      const blockNumber =
        blockResult && blockResult.value !== undefined ? Number(fromHexQuantity(String(blockResult.value))) : null;
      // Обычный перевод ETH занимает ровно 21000 газа
      const cost = gasPrice * 21_000n;
      fee = {
        cost: cost.toString(),
        costFormatted: formatUnits(cost, chain.decimals),
        symbol: chain.symbol,
        gasPrice: gasPrice.toString(),
        gasPriceGwei: formatUnits(gasPrice, 9),
        blockNumber,
      };
    } else {
      feeError = TransportError.from(gasResult?.error, "network");
    }

    // 3. Токены
    chain.tokens.forEach((token, index) => {
      const result = results[3 + index];
      if (result && result.value !== undefined) {
        assets.push(
          makeAsset(chain, fromHexQuantity(String(result.value)), {
            symbol: token.symbol,
            name: token.name,
            decimals: token.decimals,
            ...(token.address ? { contract: token.address } : {}),
            ...(token.stable !== undefined ? { stable: token.stable } : {}),
            ...(token.coingeckoId !== undefined ? { coingeckoId: token.coingeckoId } : {}),
          }),
        );
      } else {
        failures.push(toFailure(`Токен ${token.symbol}`, result?.error));
      }
    });

    return {
      chainId: chain.id,
      chain,
      address,
      assets,
      fee,
      feeError,
      failures,
      fetchedAt: Date.now(),
    };
  },

  /**
   * Читает метаданные токена прямо из контракта — если он не описан в конфиге.
   *
   * `transport` обязателен: без него метод создал бы собственный клиент
   * с настоящим fetch, и вызовы не попали бы ни в общий ограничитель,
   * ни в статистику.
   */
  async readTokenMeta(
    chain: ChainConfig,
    contract: string,
    transport?: ResilientTransport,
  ): Promise<{ symbol: string; decimals: number }> {
    const rpc = rpcFor(chain, transport);
    const results = await rpc.batch([
      { method: "eth_call", params: [{ to: contract, data: ERC20_DECIMALS }, "latest"] },
      { method: "eth_call", params: [{ to: contract, data: ERC20_SYMBOL }, "latest"] },
    ]);

    const decimalsResult = results[0];
    if (!decimalsResult || decimalsResult.value === undefined) {
      throw TransportError.from(decimalsResult?.error, "decode");
    }

    const symbolResult = results[1];
    let symbol = "TOKEN";
    if (symbolResult && symbolResult.value !== undefined) {
      symbol = decodeAbiString(String(symbolResult.value)) ?? symbol;
    }

    return { symbol, decimals: Number(fromHexQuantity(String(decimalsResult.value))) };
  },

  /** История через Blockscout — отдельный HTTP API, не JSON-RPC. */
  async fetchHistory(chain: ChainConfig, address: string, limit: number, client: JsonRpcClient): Promise<HistoryItem[]> {
    if (!chain.historyApi) return [];
    const url = `${chain.historyApi}/addresses/${address}/transactions`;
    const data = await client.transport.json<{ items?: EvmHistoryEntry[] }>(url, {
      timeout: 25_000,
      retries: 1,
    });

    const items = data.items ?? [];
    return items.slice(0, limit).map((item) => {
      const incoming = String(item.to?.hash ?? "").toLowerCase() === address.toLowerCase();
      const value = BigInt(item.value ?? "0");
      const feeValue = item.fee?.value ? BigInt(item.fee.value) : 0n;
      const status: HistoryItem["status"] =
        item.status === "ok" ? "confirmed" : item.status === "error" ? "failed" : "pending";

      return {
        chainId: chain.id,
        hash: item.hash,
        direction: incoming ? "in" : "out",
        amount: value.toString(),
        formatted: formatUnits(value, chain.decimals),
        symbol: chain.symbol,
        counter: incoming ? (item.from?.hash ?? null) : (item.to?.hash ?? null),
        timestamp: item.timestamp ? Date.parse(item.timestamp) : null,
        status,
        fee: feeValue.toString(),
        feeFormatted: formatUnits(feeValue, chain.decimals),
        explorer: `${chain.explorer}/tx/${item.hash}`,
      };
    });
  },
};

interface EvmHistoryEntry {
  hash: string;
  value?: string;
  status?: string;
  timestamp?: string;
  from?: { hash?: string };
  to?: { hash?: string };
  fee?: { value?: string };
}

/** Разбирает ABI-строку вида `0x…0020…0004USDC`. */
function decodeAbiString(hex: string): string | null {
  const clean = hex.replace(/^0x/, "");
  if (clean.length < 128) return null;
  const length = Number.parseInt(clean.slice(64, 128), 16);
  if (!Number.isFinite(length) || length <= 0 || length > 64) return null;
  const bytes = clean.slice(128, 128 + length * 2);
  let out = "";
  for (let i = 0; i < bytes.length; i += 2) {
    out += String.fromCharCode(Number.parseInt(bytes.slice(i, i + 2), 16));
  }
  return out;
}

/* ═══════════════════════════ Solana ═══════════════════════════ */

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/**
 * Solana-адаптер.
 *
 * Портфель — один пакетный запрос. SPL-токены фильтруются по белому списку:
 * на devnet тысячи мусорных минтов, и без фильтра список активов
 * превращается в свалку безымянных записей.
 */
export const solanaAdapter = {
  kind: "solana" as const,

  async fetchPortfolio(
    chain: ChainConfig,
    address: string,
    transport?: JsonRpcClient["transport"],
  ): Promise<Portfolio> {
    const rpc = rpcFor(chain, transport);

    const results = await rpc.batch([
      { method: "getBalance", params: [address] },
      {
        method: "getTokenAccountsByOwner",
        params: [address, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }],
      },
      { method: "getLatestBlockhash", params: [{ commitment: "finalized" }] },
      { method: "getEpochInfo", params: [] },
      { method: "getRecentPrioritizationFees", params: [] },
    ]);

    const assets: Asset[] = [];
    const failures: AssetFailure[] = [];
    let fee: FeeEstimate | null = null;
    let feeError: unknown = null;

    // 1. Нативный SOL
    const balanceResult = results[0];
    if (balanceResult && balanceResult.value !== undefined) {
      const value = balanceResult.value as { value?: number } | number;
      const lamports = BigInt(typeof value === "object" ? (value.value ?? 0) : value);
      assets.push(
        makeAsset(chain, lamports, {
          isNative: true,
          ...(chain.coingeckoId ? { coingeckoId: chain.coingeckoId } : {}),
        }),
      );
    } else {
      failures.push(toFailure("Баланс SOL", balanceResult?.error));
    }

    // 2. SPL-токены из белого списка
    const tokensResult = results[1];
    if (tokensResult && tokensResult.value !== undefined) {
      const accounts = (tokensResult.value as { value?: SplTokenAccount[] }).value ?? [];
      const totals = new Map<string, { token: TokenSpec; amount: bigint }>();

      for (const account of accounts) {
        const info = account.account?.data?.parsed?.info;
        if (!info?.mint || !info.tokenAmount) continue;
        const known = chain.tokens.find((token) => token.mint === info.mint);
        if (!known) continue; // мусорные минты devnet пропускаем

        const current = totals.get(info.mint) ?? { token: known, amount: 0n };
        current.amount += BigInt(info.tokenAmount.amount ?? "0");
        totals.set(info.mint, current);
      }

      for (const [mint, entry] of totals) {
        assets.push(
          makeAsset(chain, entry.amount, {
            symbol: entry.token.symbol,
            name: entry.token.name,
            decimals: entry.token.decimals,
            contract: mint,
            ...(entry.token.stable !== undefined ? { stable: entry.token.stable } : {}),
          }),
        );
      }
    } else {
      failures.push(toFailure("SPL-токены", tokensResult?.error));
    }

    // 3. Комиссия
    const blockhashResult = results[2];
    if (blockhashResult && blockhashResult.value !== undefined) {
      const feesResult = results[4];
      const fees = (feesResult?.value as Array<{ prioritizationFee?: number }> | undefined) ?? [];
      const priority = fees.reduce((max, entry) => {
        const value = BigInt(entry.prioritizationFee ?? 0);
        return value > max ? value : max;
      }, 0n);
      // Базовая комиссия Solana — 5000 лампортов за одну подпись
      const base = 5000n;
      const cost = base + priority;
      const epochInfo = results[3]?.value as { absoluteSlot?: number; epoch?: number } | undefined;
      const blockhashValue = blockhashResult.value as { value?: { blockhash?: string } };

      fee = {
        cost: cost.toString(),
        costFormatted: formatUnits(cost, chain.decimals),
        symbol: chain.symbol,
        base: base.toString(),
        priority: priority.toString(),
        blockhash: blockhashValue.value?.blockhash ?? null,
        blockNumber: epochInfo?.absoluteSlot ?? null,
        epoch: epochInfo?.epoch ?? null,
      };
    } else {
      feeError = TransportError.from(blockhashResult?.error, "network");
    }

    return {
      chainId: chain.id,
      chain,
      address,
      assets,
      fee,
      feeError,
      failures,
      fetchedAt: Date.now(),
    };
  },

  /**
   * История: сначала список подписей, затем детали каждой.
   *
   * Детали запрашиваются последовательно. Параллельный залп к публичному
   * узлу почти гарантированно даёт 429 — лимит считается по запросам.
   */
  async fetchHistory(
    chain: ChainConfig,
    address: string,
    limit: number,
    client: JsonRpcClient,
  ): Promise<HistoryItem[]> {
    const rpc = rpcFor(chain, client.transport);
    const signatures = await rpc.call<SolanaSignature[]>("getSignaturesForAddress", [
      address,
      { limit },
    ]);
    if (!Array.isArray(signatures) || !signatures.length) return [];

    const items: HistoryItem[] = [];

    for (const signature of signatures) {
      let detail: SolanaTransaction | null = null;
      try {
        detail = await rpc.call<SolanaTransaction>("getTransaction", [
          signature.signature,
          { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 },
        ]);
      } catch {
        // Детали недоступны — покажем операцию с тем, что знаем из подписи
      }

      items.push(buildSolanaHistoryItem(chain, address, signature, detail));
    }

    return items;
  },
};

function buildSolanaHistoryItem(
  chain: ChainConfig,
  address: string,
  signature: SolanaSignature,
  detail: SolanaTransaction | null,
): HistoryItem {
  const meta = detail?.meta;
  const accountKeys = detail?.transaction?.message?.accountKeys ?? [];
  const index = accountKeys.findIndex((key) => (typeof key === "string" ? key : key.pubkey) === address);

  let delta = 0n;
  if (meta?.preBalances && meta?.postBalances && index >= 0) {
    delta = BigInt(meta.postBalances[index] ?? 0) - BigInt(meta.preBalances[index] ?? 0);
  }

  const fee = BigInt(meta?.fee ?? 0);
  // Если баланс уменьшился, в разницу входит и комиссия — вычитаем её,
  // чтобы показать сумму перевода, а не списание целиком.
  const amount = delta < 0n ? -delta - fee : delta;
  const failed = signature.err !== null && signature.err !== undefined;

  return {
    chainId: chain.id,
    hash: signature.signature,
    direction: delta >= 0n ? "in" : "out",
    amount: (amount < 0n ? -amount : amount).toString(),
    formatted: formatUnits(amount < 0n ? -amount : amount, chain.decimals),
    symbol: chain.symbol,
    counter: null,
    timestamp: signature.blockTime ? signature.blockTime * 1000 : null,
    status: failed ? "failed" : signature.confirmationStatus === "finalized" ? "confirmed" : "pending",
    fee: fee.toString(),
    feeFormatted: formatUnits(fee, chain.decimals),
    explorer: `${chain.explorer}/tx/${signature.signature}?cluster=devnet`,
    memo: signature.memo ?? null,
    slot: signature.slot,
    errorText: failed ? describeSolanaError(signature.err) : null,
  };
}

interface SplTokenAccount {
  account?: {
    data?: {
      parsed?: {
        info?: {
          mint?: string;
          tokenAmount?: { amount?: string; decimals?: number; uiAmount?: number | null };
        };
      };
    };
  };
}

interface SolanaSignature {
  signature: string;
  slot: number;
  err: unknown;
  memo: string | null;
  blockTime: number | null;
  confirmationStatus?: string;
}

interface SolanaTransaction {
  meta?: {
    fee?: number;
    err?: unknown;
    preBalances?: number[];
    postBalances?: number[];
  };
  transaction?: {
    message?: {
      accountKeys?: Array<string | { pubkey: string }>;
    };
  };
}

/** Объясняет ошибку Solana человеческим языком. */
export function describeSolanaError(error: unknown): string | null {
  if (!error) return null;
  if (typeof error === "string") return error;

  const text = JSON.stringify(error);
  const known: Array<[string, string]> = [
    ["InsufficientFundsForRent", "Недостаточно средств для перевода"],
    ["AccountNotFound", "Аккаунт получателя не существует в сети"],
    ["insufficient lamports", "Недостаточно SOL на счёте"],
    ["AccountInUse", "Аккаунт занят другой транзакцией"],
    ["InvalidAccountForFee", "С этого аккаунта нельзя оплатить комиссию"],
    ["BlockhashNotFound", "Устаревший blockhash — повторите отправку"],
  ];
  for (const [needle, message] of known) {
    if (text.includes(needle)) return message;
  }
  return text.slice(0, 200);
}

/* ═══════════════════════════ TRON ═══════════════════════════ */

/** Базовая стоимость перевода TRX в sun, если сеть не сообщила свою. */
const TRON_DEFAULT_FEE = 1_000_000n;

/**
 * TRON-адаптер.
 *
 * У TronGrid нет пакетного JSON-RPC: это набор HTTP-методов. Портфель
 * собирается за два обращения — состояние аккаунта и вызов TRC-20.
 */
export const tronAdapter = {
  kind: "tron" as const,

  async fetchPortfolio(
    chain: ChainConfig,
    address: string,
    transport?: JsonRpcClient["transport"],
  ): Promise<Portfolio> {
    const client = rpcFor(chain, transport);
    const base = chain.rpc[0]!;
    const assets: Asset[] = [];
    const failures: AssetFailure[] = [];

    // 1. Состояние аккаунта: баланс и признак активации.
    // Неактивированный аккаунт приходит пустым объектом — это не ошибка,
    // а нулевой баланс, и в интерфейсе это разные вещи.
    const account = await client.transport.postJson<TronAccount>(
      `${base}/wallet/getaccount`,
      { address, visible: true },
      { timeout: 15_000 },
    );

    const sun = BigInt(account?.balance ?? 0);
    const native = makeAsset(chain, sun, {
      isNative: true,
      ...(chain.coingeckoId ? { coingeckoId: chain.coingeckoId } : {}),
    });
    native.activated = Boolean(account?.address);
    assets.push(native);

    // 2. Балансы TRC-20
    const ownerHex = tronToHex41(address);
    for (const token of chain.tokens) {
      if (!token.address || !ownerHex) {
        failures.push(toFailure(`Токен ${token.symbol}`, new Error("Не указан адрес контракта")));
        continue;
      }
      try {
        const result = await client.transport.postJson<TronConstantResult>(
          `${base}/wallet/triggerconstantcontract`,
          {
            owner_address: address,
            contract_address: token.address,
            function_selector: "balanceOf(address)",
            parameter: ownerHex.replace(/^41/, "").padStart(64, "0"),
            visible: true,
          },
          { timeout: 15_000 },
        );

        const constant = result?.constant_result?.[0];
        if (!constant) {
          // Пустой результат означает revert: контракт не отдал баланс
          throw new TransportError("rpc", `Контракт ${token.symbol} не вернул баланс`, {
            retryable: false,
            details: "Возможно, токен не развёрнут в этой сети",
          });
        }

        assets.push(
          makeAsset(chain, BigInt(`0x${constant}`), {
            symbol: token.symbol,
            name: token.name,
            decimals: token.decimals,
            contract: token.address,
            ...(token.stable !== undefined ? { stable: token.stable } : {}),
          }),
        );
      } catch (error) {
        failures.push(toFailure(`Токен ${token.symbol}`, error));
      }
    }

    // 3. Комиссия. У TRON перевод TRX оплачивается из бесплатной
    // пропускной способности, поэтому отдельный запрос не нужен.
    const fee: FeeEstimate = {
      cost: TRON_DEFAULT_FEE.toString(),
      costFormatted: formatUnits(TRON_DEFAULT_FEE, chain.decimals),
      symbol: chain.symbol,
      blockNumber: null,
      freeNet: true,
    };

    return {
      chainId: chain.id,
      chain,
      address,
      assets,
      fee,
      feeError: null,
      failures,
      fetchedAt: Date.now(),
    };
  },

  /**
   * История операций.
   *
   * Важная деталь: у TronGrid это GET-запрос. Тот же путь через POST
   * возвращает 405, и на этом легко потерять час отладки.
   */
  async fetchHistory(
    chain: ChainConfig,
    address: string,
    limit: number,
    client: JsonRpcClient,
  ): Promise<HistoryItem[]> {
    const base = chain.rpc[0]!;
    const url = `${base}/v1/accounts/${address}/transactions?limit=${Math.min(limit, 50)}`;
    const data = await client.transport.json<{ data?: TronTransaction[] }>(url, {
      timeout: 25_000,
      retries: 1,
    });

    const items = data.data ?? [];
    return items.map((item) => {
      const contract = item.raw_data?.contract?.[0];
      const value = contract?.parameter?.value ?? {};
      const owner = value.owner_address ? tronFromHex41Address(value.owner_address) : null;
      const target = value.to_address ? tronFromHex41Address(value.to_address) : null;
      const incoming = owner !== address;
      const amount = BigInt(value.amount ?? 0);
      const failed = Boolean(item.ret?.[0] && item.ret[0].contractRet !== "SUCCESS");
      const fee = BigInt(item.fee ?? 0);

      return {
        chainId: chain.id,
        hash: item.txID,
        direction: incoming ? "in" : "out",
        amount: amount.toString(),
        formatted: formatUnits(amount, chain.decimals),
        symbol: chain.symbol,
        counter: incoming ? owner : target,
        timestamp: item.block_timestamp ?? null,
        status: failed ? "failed" : "confirmed",
        fee: fee.toString(),
        feeFormatted: formatUnits(fee, chain.decimals),
        explorer: `${chain.explorer}/#/transaction/${item.txID}`,
        errorText: failed ? (item.ret?.[0]?.contractRet ?? "Отклонено сетью") : null,
      };
    });
  },
};

interface TronAccount {
  address?: string;
  balance?: number;
  create_time?: number;
}

interface TronConstantResult {
  constant_result?: string[];
  result?: { message?: string };
}

interface TronTransaction {
  txID: string;
  fee?: number;
  block_timestamp?: number;
  ret?: Array<{ contractRet?: string }>;
  raw_data?: {
    contract?: Array<{
      type?: string;
      parameter?: {
        value?: {
          owner_address?: string;
          to_address?: string;
          amount?: number;
        };
      };
    }>;
  };
}

/**
 * hex41-адрес TRON в base58.
 *
 * Используем проверенную функцию из address.ts, а не локальную копию:
 * base58 для адресов TRON обязан включать четыре байта контрольной суммы
 * (двойной SHA-256). Копия без неё выдаёт строку, которая выглядит как
 * адрес, но ведёт в никуда — отправив на неё средства, их не вернуть.
 */
function tronFromHex41Address(hex: string): string {
  return tronFromHex41(hex);
}
