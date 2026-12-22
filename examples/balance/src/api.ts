import type {
  EncryptedResource,
  FeeResponse,
  Parameters,
  SupportedChainConfig,
  TokenRegistry,
} from "@anomaorg/anoma-app-sdk";
import {
  bigIntReplacer,
  fromHex,
  normalizeHex,
} from "@anomaorg/anoma-app-sdk/primitives";
import type { Address, Hex } from "viem";

const backendUrl = "https://pay.v2.prod.heliax.app";
const indexerUrl = "https://galileo.v2.prod.heliax.app";

type NetworkConfiguration = Omit<
  SupportedChainConfig,
  "network" | "tokens" | "feePublicKeys"
> & {
  chain: string;
  tokens: Omit<TokenRegistry, "network">[];
  feeAuthorityPk: string;
  feeDiscoveryPk: string;
  feeEncryptionPk: string;
  feeNullifierKeyCommitment: string;
};

export type TransactionResult = {
  requestId: string;
  status:
    | "pending"
    | "validating"
    | "proofGeneration"
    | "broadcast"
    | "completed"
    | "failed";
  transactionHash?: Hex | null;
  error?: string | null;
};

type IndexerResources = {
  resources: {
    chain: number;
    resources: {
      resource_payload: { blob: string };
      transaction_hash: string;
      transaction_timestamp: number;
    }[];
  }[];
};

type NullifyingTransactions = {
  chain_id: number;
  contract_address: Address;
  nullifiers: { tag: string; transaction_hash: string; timestamp: number }[];
}[];

class ResponseError extends Error {
  constructor(
    readonly status: number,
    url: string,
    body: string
  ) {
    super(`${url} failed: ${status} ${body}`);
  }
}

const request = async <T>(url: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new ResponseError(response.status, url, await response.text());
  }
  return (await response.json()) as T;
};

const post = <T>(url: string, body: unknown) =>
  request<T>(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body, bigIntReplacer),
  });

export const getChains = async (): Promise<SupportedChainConfig[]> => {
  const { configurations } = await request<{
    configurations: NetworkConfiguration[];
  }>(`${backendUrl}/configuration/all`);
  return configurations
    .filter(config => config.enabled)
    .map(config => ({
      ...config,
      network: config.chain,
      tokens: config.tokens.map(token => ({ ...token, network: config.chain })),
      feePublicKeys: {
        authorityPublicKey: fromHex(`0x${config.feeAuthorityPk}`),
        discoveryPublicKey: fromHex(`0x${config.feeDiscoveryPk}`),
        encryptionPublicKey: fromHex(`0x${config.feeEncryptionPk}`),
        nullifierKeyCommitment: fromHex(
          `0x${config.feeNullifierKeyCommitment}`
        ),
      },
    }));
};

/**
 * Fetches the encrypted resources sent to a discovery key. The indexer only
 * scans for keys it knows and answers 401 to the others, so an unknown key is
 * registered, which hands its private half to the indexer, and retried.
 */
export const getEncryptedResources = async (keyPair: {
  privateKey: Hex;
  publicKey: Hex;
}): Promise<EncryptedResource[]> => {
  const getTags = () =>
    request<IndexerResources>(`${indexerUrl}/tags`, {
      headers: { "x-discovery-key": keyPair.privateKey },
    });

  const { resources } = await getTags().catch(async (error: unknown) => {
    if (!(error instanceof ResponseError) || error.status !== 401) throw error;
    await post(`${indexerUrl}/add_key`, {
      public_key: keyPair.publicKey,
      secret_key: keyPair.privateKey,
    });
    return getTags();
  });

  return resources.flatMap(group =>
    group.resources.map(resource => ({
      // The indexer sends hex without the 0x prefix the SDK expects.
      payload: `0x${normalizeHex(resource.resource_payload.blob)}` as const,
      transactionHash: resource.transaction_hash,
      transactionTimestamp: resource.transaction_timestamp,
      chainId: group.chain,
    }))
  );
};

/** Returns which of the given nullifiers are already on chain, i.e. spent. */
export const getSpentNullifiers = async (
  nullifiers: string[]
): Promise<Set<string>> => {
  if (nullifiers.length === 0) return new Set();
  const spent = await post<NullifyingTransactions>(
    `${indexerUrl}/nullifying-transactions`,
    { nullifiers }
  );
  return new Set(
    spent.flatMap(contract => contract.nullifiers.map(n => normalizeHex(n.tag)))
  );
};

/** The SDK encodes resources in camelCase, the backend reads snake_case. */
const toBackendParameters = ({ resources }: Parameters) => {
  const format = <T extends { resource: object }>(item: T) => ({
    ...item,
    resource: Object.fromEntries(
      Object.entries(item.resource).map(([key, value]) => [
        key.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`),
        value,
      ])
    ),
  });
  return {
    resources: resources.map(r =>
      "consumed" in r ?
        { consumed: format(r.consumed) }
      : { created: format(r.created) }
    ),
  };
};

export const estimateFee = async (
  network: string,
  feeToken: Address,
  parameters: Parameters
): Promise<bigint> => {
  const { baseFee, percentageFee } = await post<FeeResponse>(
    `${backendUrl}/transactions/${network}/estimate-fee`,
    { feeToken, transaction: toBackendParameters(parameters) }
  );
  const [base, percentage] = [BigInt(baseFee), BigInt(percentageFee)];
  return base > percentage ? base : percentage;
};

/** Submits a transfer to be proven and sent on chain. This moves funds. */
export const submitTransfer = (network: string, parameters: Parameters) =>
  post<{ requestId: string }>(
    `${backendUrl}/transactions/${network}`,
    toBackendParameters(parameters)
  );

export const getTransactionResult = (requestId: string) =>
  request<TransactionResult>(`${backendUrl}/transactions/${requestId}`);
