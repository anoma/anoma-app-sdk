import {
  decodePayAddress,
  getUserPublicKeysFromKeyring,
  ParametersDraftResolver,
  PayloadBuilder,
  TransferBuilder,
  type AppResource,
  type Parameters,
  type SupportedChainConfig,
  type TokenRegistry,
  type UserKeyring,
} from "@anomaorg/anoma-app-sdk";
import { fromHex } from "@anomaorg/anoma-app-sdk/primitives";
import { estimateFee, type NetworkConfiguration } from "./api";

const toChainConfig = (config: NetworkConfiguration): SupportedChainConfig => ({
  ...config,
  network: config.chain,
  tokens: config.tokens.map(token => ({ ...token, network: config.chain })),
  feePublicKeys: {
    authorityPublicKey: fromHex(`0x${config.feeAuthorityPk}`),
    discoveryPublicKey: fromHex(`0x${config.feeDiscoveryPk}`),
    encryptionPublicKey: fromHex(`0x${config.feeEncryptionPk}`),
    nullifierKeyCommitment: fromHex(`0x${config.feeNullifierKeyCommitment}`),
  },
});

type TransferProps = {
  keyring: UserKeyring;
  config: NetworkConfiguration;
  /** The sender's unspent resources, as returned by `getBalances`. */
  resources: AppResource[];
  token: TokenRegistry;
  payAddress: string;
  /** In the token's smallest unit. */
  quantity: bigint;
};

/**
 * Builds and signs a private transfer, including its fee. Throws
 * `InsufficientResourcesError` when the balance doesn't cover both. Nothing is
 * sent until the parameters go to `submitTransfer`.
 */
export const prepareTransfer = async ({
  keyring,
  config,
  resources,
  token,
  payAddress,
  quantity,
}: TransferProps): Promise<{ parameters: Parameters; fee: bigint }> => {
  const chain = toChainConfig(config);
  const builder = await TransferBuilder.init(chain.transferLogicVerifyingKey);
  // The resolver matches resources by token address only.
  const chainResources = resources.filter(r => r.chainId === chain.chainId);

  const build = (fee: bigint) => {
    const resolved = new ParametersDraftResolver(
      builder,
      getUserPublicKeysFromKeyring(keyring),
      keyring.nullifierKeyPair.nk,
      chain
    )
      .addReceiver({
        type: "AnomaAddress",
        userPublicKeys: decodePayAddress(payAddress),
        quantity,
        token,
      })
      .addReceiver({
        type: "AnomaAddress",
        userPublicKeys: chain.feePublicKeys,
        quantity: fee,
        token,
      })
      .build(chainResources);
    return new PayloadBuilder(resolved)
      .withAuthorization(keyring.authorityKeyPair.privateKey)
      .build();
  };

  // A higher fee can pull in more resources, which raises the fee again, so
  // re-estimate until the fee paid is within 5% of the estimate, which already
  // carries a margin over the real cost.
  let fee = 0n;
  let parameters = build(fee);
  for (;;) {
    const estimated = await estimateFee(
      chain.network,
      token.address,
      parameters
    );
    if (fee * 100n >= estimated * 95n) return { parameters, fee };
    fee = estimated;
    parameters = build(fee);
  }
};
