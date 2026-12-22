import {
  aggregateTokenBalances,
  attachNullifiers,
  createUserKeyringFromIkm,
  deserializeResourcesPayload,
  getPayAddressFromKeyring,
  initSdk,
  isAllowedToken,
  NullifierKey,
  pickNonEphemeralResources,
  tokenId,
  type AppResource,
  type SupportedChainConfig,
  type TokenId,
  type UserKeyring,
} from "@anomaorg/anoma-app-sdk";
import {
  fromHex,
  stringToBytes,
  toHex,
} from "@anomaorg/anoma-app-sdk/primitives";
import { isHex, parseUnits } from "viem";
import {
  getChains,
  getEncryptedResources,
  getSpentNullifiers,
  getTransactionResult,
} from "./api";
import { sendTransfer } from "./transfer";

// Any string. The keyring is derived from it, so it is NOT a private key or a
// mnemonic — never put a real one here. Change it to get a different account.
const seed = "anoma-pay-example-seed-do-not-use-with-real-funds";

/** Decrypts the indexer resources and aggregates the unspent ones per token. */
const getBalances = async (
  keyring: UserKeyring,
  chains: SupportedChainConfig[]
) => {
  const encryptedResources = await getEncryptedResources({
    privateKey: toHex(keyring.discoveryKeyPair.privateKey),
    publicKey: toHex(keyring.discoveryKeyPair.publicKey),
  });

  const networks = new Map(chains.map(c => [c.chainId, c.network]));
  const tokens = chains.flatMap(chain => chain.tokens);

  const decrypted = await deserializeResourcesPayload(
    keyring.encryptionKeyPair.privateKey,
    encryptedResources
  );
  const owned = attachNullifiers(
    pickNonEphemeralResources(decrypted),
    new NullifierKey(keyring.nullifierKeyPair.nk)
  );
  const spent = await getSpentNullifiers(owned.map(r => r.nullifierHex));

  const available = owned.flatMap((r): AppResource[] => {
    const network = networks.get(r.chainId);
    if (!network || spent.has(r.nullifierHex)) return [];
    if (!isAllowedToken(tokens, network, r.erc20TokenAddress)) return [];
    return [
      {
        ...r.encoded,
        chainId: r.chainId,
        network,
        erc20TokenAddress: r.erc20TokenAddress,
        forwarder: r.forwarder,
      },
    ];
  });

  // Empty price map: balances are shown in token units, not USD.
  return aggregateTokenBalances(available, tokens, {});
};

const $ = <T extends Element>(selector: string): T =>
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  document.querySelector<T>(selector)!;

const form = $<HTMLFormElement>("#send");
const fieldset = $<HTMLFieldSetElement>("#send fieldset");
const status = $<HTMLParagraphElement>("#status");

const showError = (error: unknown) => {
  status.textContent = String(error);
};

const main = async () => {
  await initSdk();

  const keyring = createUserKeyringFromIkm(
    isHex(seed) ? fromHex(seed) : stringToBytes(seed),
    "anoma-pay:keyring-seed"
  );
  $("#address").textContent = getPayAddressFromKeyring(keyring);

  const chains = await getChains();
  const { balancesPerToken } = await getBalances(keyring, chains);
  const balances = Object.values(balancesPerToken);
  $("#balances").replaceChildren(
    ...balances.map(({ token, formatted }) => {
      const item = document.createElement("li");
      item.textContent = `${formatted} ${token.symbol} (${token.network})`;
      return item;
    })
  );
  $("#send select").replaceChildren(
    ...balances.map(({ token }) => new Option(tokenId(token)))
  );

  const send = async (data: FormData) => {
    // Read again, since a resource spent by an earlier transfer is rejected.
    const { resources } = await getBalances(keyring, chains);
    const { token } = balancesPerToken[data.get("token") as TokenId];
    const { requestId } = await sendTransfer(
      keyring,
      chains.find(chain => chain.network === token.network)!,
      token,
      resources,
      data.get("to") as string,
      parseUnits(data.get("amount") as string, token.decimals)
    );

    for (;;) {
      const result = await getTransactionResult(requestId);
      status.textContent = `${result.status} ${result.transactionHash ?? ""}`;
      if (result.status === "failed") throw new Error(result.error ?? "Failed");
      if (result.status === "completed") return;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  };

  form.addEventListener("submit", event => {
    event.preventDefault();
    const data = new FormData(form);
    fieldset.disabled = true;
    status.textContent = "Preparing…";
    send(data)
      .catch(showError)
      .finally(() => {
        fieldset.disabled = false;
      });
  });

  fieldset.disabled = balances.length === 0;
  status.textContent = balances.length === 0 ? "No balances yet" : "";
};

main().catch(showError);
