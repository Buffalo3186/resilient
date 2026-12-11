/**
 * Конфигурации сетей.
 *
 * Здесь только описание: адреса узлов, токены, обозреватели. Логика работы
 * с сетью — в адаптерах, чтобы одна и та же сеть могла быть описана
 * по-разному (тестнет, мейннет, свой узел) без правки кода.
 */

import type { ChainConfig } from "./types.ts";

/**
 * Ethereum Sepolia — тестовая сеть. Публичный узел, лимиты мягкие,
 * для демонстрации и разработки подходит.
 */
export const sepolia: ChainConfig = {
  id: "sepolia",
  name: "Sepolia",
  kind: "evm",
  short: "ETH",
  symbol: "ETH",
  decimals: 18,
  color: "#627eea",
  badge: "Ethereum testnet",
  chainId: 11_155_111,
  rpc: [
    "https://ethereum-sepolia-rpc.publicnode.com",
    "https://1rpc.io/sepolia",
  ],
  explorer: "https://sepolia.etherscan.io",
  faucet: "https://sepoliafaucet.com",
  historyApi: "https://eth-sepolia.blockscout.com/api/v2",
  coingeckoId: "ethereum",
  tokens: [
    {
      symbol: "USDC",
      name: "USD Coin",
      address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
      decimals: 6,
      stable: true,
    },
    {
      symbol: "LINK",
      name: "ChainLink Token",
      address: "0x779877A7B0D9E8603169DdbD7836e478b4624789",
      decimals: 18,
      coingeckoId: "chainlink",
    },
    {
      symbol: "WETH",
      name: "Wrapped Ether",
      address: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
      decimals: 18,
      coingeckoId: "ethereum",
    },
  ],
};

/** Solana Devnet — тестовая сеть. */
export const solanaDevnet: ChainConfig = {
  id: "solana",
  name: "Solana Devnet",
  kind: "solana",
  short: "SOL",
  symbol: "SOL",
  decimals: 9,
  color: "#14b88a",
  badge: "Solana testnet",
  rpc: ["https://api.devnet.solana.com"],
  explorer: "https://explorer.solana.com",
  faucet: "https://faucet.solana.com",
  coingeckoId: "solana",
  tokens: [
    {
      symbol: "USDC",
      name: "USD Coin (devnet)",
      mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      decimals: 6,
      stable: true,
    },
  ],
};

/** TRON Nile — тестовая сеть. */
export const tronNile: ChainConfig = {
  id: "tron",
  name: "TRON Nile",
  kind: "tron",
  short: "TRX",
  symbol: "TRX",
  decimals: 6,
  color: "#eb0029",
  badge: "TRON testnet",
  rpc: ["https://nile.trongrid.io"],
  explorer: "https://nile.tronscan.org",
  faucet: "https://nileex.io/join/getJoinPage",
  coingeckoId: "tron",
  tokens: [
    {
      symbol: "USDT",
      name: "Tether USD (Nile)",
      address: "TXLAQ63Xg1NAzckPwKHvzw7CSEmLMEqcdj",
      decimals: 6,
      stable: true,
    },
  ],
};

/** Набор тестовых сетей — то, что используется в демонстрационном стенде. */
export const TESTNETS: ChainConfig[] = [sepolia, solanaDevnet, tronNile];
