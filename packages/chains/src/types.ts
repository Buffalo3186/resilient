/**
 * Описание сетей и типы данных, которые отдают адаптеры.
 *
 * Адаптер приводит ответ конкретного блокчейна к общему виду: баланс, история,
 * комиссия. Потребителю не нужно знать, что у TRON адрес в base58 с байтом
 * 0x41, а у Solana комиссия измеряется в лампортах — он работает с `Asset`
 * и `HistoryItem`.
 */

/** Семейство блокчейна: определяет способ обращения к узлу. */
export type ChainKind = "evm" | "solana" | "tron";

/** Токен внутри сети: контракт и его параметры. */
export interface TokenSpec {
  /** Тикер: `USDC`, `USDT`, `LINK`. */
  symbol: string;
  /** Человекочитаемое название. */
  name: string;
  /** Для EVM и TRON — адрес контракта. */
  address?: string;
  /** Для Solana — адрес минта. */
  mint?: string;
  /** Знаков после запятой. */
  decimals: number;
  /** Стейблкоин: цена считается равной доллару, курс не запрашивается. */
  stable?: boolean;
  /** Идентификатор в CoinGecko для получения цены. */
  coingeckoId?: string;
}

/** Конфигурация сети. */
export interface ChainConfig {
  /** Внутренний идентификатор: `sepolia`, `solana`, `tron`. */
  id: string;
  /** Отображаемое имя. */
  name: string;
  /** Семейство блокчейна. */
  kind: ChainKind;
  /** Короткое обозначение для интерфейса. */
  short: string;
  /** Тикер нативной монеты. */
  symbol: string;
  /** Знаков после запятой у нативной монеты. */
  decimals: number;
  /** Цвет для интерфейса. */
  color: string;
  /** Подпись вида сети: `Ethereum testnet`. */
  badge: string;
  /** Список RPC-адресов: запросы идут по порядку, пока какой-нибудь не ответит. */
  rpc: string[];
  /** Обозреватель блоков. */
  explorer: string;
  /** Краник для пополнения тестовыми монетами. */
  faucet?: string;
  /** Идентификатор в CoinGecko для нативной монеты. */
  coingeckoId?: string;
  /** Номер сети для EVM. */
  chainId?: number;
  /** API истории транзакций, если он отдельный. */
  historyApi?: string;
  /** Токены, балансы которых отслеживаются. */
  tokens: TokenSpec[];
}

/** Баланс одного актива. */
export interface Asset {
  /** Сеть, к которой относится актив. */
  chainId: string;
  /** Название сети. */
  chainName: string;
  /** Тикер. */
  symbol: string;
  /** Название актива. */
  name: string;
  /** Знаков после запятой. */
  decimals: number;
  /** Баланс в минимальных единицах (wei, лампорты, sun). */
  raw: string;
  /** Баланс в человекочитаемом виде. */
  formatted: string;
  /** Нативный ли это актив сети. */
  isNative: boolean;
  /** Адрес контракта или минта, если это токен. */
  contract?: string;
  /** Стейблкоин. */
  stable?: boolean;
  /** Идентификатор в CoinGecko. */
  coingeckoId?: string;
  /** Цвет актива для интерфейса. */
  color: string;
  /** Признак активации аккаунта — только у TRON. */
  activated?: boolean;
}

/** Оценка комиссии сети. */
export interface FeeEstimate {
  /** Стоимость в минимальных единицах сети. */
  cost: string;
  /** Стоимость в человекочитаемом виде. */
  costFormatted: string;
  /** Тикер, в котором платится комиссия. */
  symbol: string;
  /** Цена газа в wei — только EVM. */
  gasPrice?: string;
  /** Цена газа в gwei — только EVM. */
  gasPriceGwei?: string;
  /** Базовая комиссия в лампортах — только Solana. */
  base?: string;
  /** Приоритетная комиссия — только Solana. */
  priority?: string;
  /** Актуальный blockhash — только Solana, нужен для подписи. */
  blockhash?: string | null;
  /** Номер блока или слота. */
  blockNumber?: number | null;
  /** Номер эпохи — только Solana. */
  epoch?: number | null;
  /** Есть ли бесплатный лимит пропускной способности — только TRON. */
  freeNet?: boolean;
}

/** Что именно не удалось загрузить внутри сети. */
export interface AssetFailure {
  /** Название актива или группы: `Баланс ETH`, `Токен USDC`. */
  what: string;
  /** Причина сбоя. */
  error: unknown;
}

/** Результат загрузки портфеля по одной сети. */
export interface Portfolio {
  chainId: string;
  chain: ChainConfig;
  address: string;
  /** Загруженные активы: упавшие сюда не попадают. */
  assets: Asset[];
  /** Комиссия сети, если её удалось получить. */
  fee: FeeEstimate | null;
  /** Почему не удалось получить комиссию. */
  feeError: unknown;
  /** Активы, которые не загрузились, с причинами. */
  failures: AssetFailure[];
  /** Когда снимок получен. */
  fetchedAt: number;
}

/** Направление операции. */
export type Direction = "in" | "out";

/** Статус операции. */
export type TxStatus = "confirmed" | "pending" | "failed";

/** Одна операция в истории. */
export interface HistoryItem {
  chainId: string;
  /** Хеш транзакции. */
  hash: string;
  direction: Direction;
  /** Сумма в минимальных единицах. */
  amount: string;
  /** Сумма в человекочитаемом виде. */
  formatted: string;
  symbol: string;
  /** Вторая сторона: отправитель для входящей, получатель для исходящей. */
  counter: string | null;
  /** Время операции в миллисекундах. */
  timestamp: number | null;
  status: TxStatus;
  /** Комиссия в минимальных единицах. */
  fee: string;
  /** Комиссия в человекочитаемом виде. */
  feeFormatted: string;
  /** Ссылка на обозреватель блоков. */
  explorer: string;
  /** Текст ошибки, если операция не прошла. */
  errorText?: string | null;
  /** Заметка к переводу — только Solana. */
  memo?: string | null;
  /** Номер слота — только Solana. */
  slot?: number;
}

/** Результат проверки адреса. */
export interface AddressCheck {
  ok: boolean;
  /** Причина отказа — готовая к показу. */
  reason?: string;
}

/** Цена актива. */
export interface PriceInfo {
  usd: number;
  /** Изменение за 24 часа в процентах. */
  change: number | null;
}
