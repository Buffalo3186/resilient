/**
 * @resilient-labs/rpc — транспорт, который переживает сбои внешних сервисов.
 *
 * Что внутри:
 *  - `ResilientClient` — HTTP с таймаутами, повторами и ограничением нагрузки;
 *  - `JsonRpcClient`  — JSON-RPC с переключением между узлами и пакетным режимом;
 *  - `TransportError` — единая ошибка с полем `kind`;
 *  - `RateLimiter`, `CircuitBreaker` — кирпичи, если нужна своя сборка;
 *  - `poll` — ожидание результата с таймаутом.
 *
 * Минимальный пример:
 * ```ts
 * import { JsonRpcClient } from "@resilient-labs/rpc";
 *
 * const rpc = new JsonRpcClient({
 *   endpoints: ["https://primary.example.com", "https://backup.example.com"],
 * });
 *
 * try {
 *   const block = await rpc.call<string>("eth_blockNumber");
 * } catch (error) {
 *   if (TransportError.is(error)) console.log(error.kind, error.hint);
 * }
 * ```
 */

export { ResilientClient } from "./client.ts";
export { JsonRpcClient, poll } from "./jsonrpc.ts";
export type { JsonRpcClientOptions, RpcCall } from "./jsonrpc.ts";
export { TransportError } from "./errors.ts";
export { RateLimiter, CircuitBreaker, sleep, hostOf } from "./limits.ts";
export type {
  BatchItem,
  BreakerOptions,
  BreakerState,
  ClientStats,
  ErrorKind,
  LimiterOptions,
  RequestOptions,
  ResilientClientOptions,
  TransportErrorOptions,
  TransportResponse,
} from "./types.ts";
