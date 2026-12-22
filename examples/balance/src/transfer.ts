import {
  decodePayAddress,
  getUserPublicKeysFromKeyring,
  ParametersDraftResolver,
  PayloadBuilder,
  TransferBuilder,
  type AppResource,
  type SupportedChainConfig,
  type TokenRegistry,
  type UserKeyring,
} from "@anomaorg/anoma-app-sdk";
import { estimateFee, submitTransfer } from "./api";

/** Sends `quantity`, in the token's smallest unit. This moves funds. */
export const sendTransfer = async (
  keyring: UserKeyring,
  chain: SupportedChainConfig,
  token: TokenRegistry,
  resources: AppResource[],
  payAddress: string,
  quantity: bigint
) => {
  const builder = await TransferBuilder.init(chain.transferLogicVerifyingKey);

  const build = (fee: bigint) => {
    const transfer = new ParametersDraftResolver(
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
      // The resolver matches resources by token address only, not by chain.
      .build(resources.filter(r => r.chainId === chain.chainId));

    return new PayloadBuilder(transfer)
      .withAuthorization(keyring.authorityKeyPair.privateKey)
      .build();
  };

  // Estimated once to keep this short. Paying the fee can spend more resources
  // and raise the real cost; past the estimate's margin, the backend rejects
  // the transfer. A real app should re-estimate until the fee settles.
  const fee = await estimateFee(chain.network, token.address, build(0n));
  return submitTransfer(chain.network, build(fee));
};
