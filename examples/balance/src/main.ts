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
  type AggregatedTokenBalance,
  type AppResource,
  type UserKeyring,
} from "@anomaorg/anoma-app-sdk";
import {
  fromHex,
  stringToBytes,
  toHex,
} from "@anomaorg/anoma-app-sdk/primitives";
import { isHex } from "viem";
import {
  getConfigurations,
  getEncryptedResources,
  getSpentNullifiers,
} from "./api";

// Any string. The keyring is derived from it, so it is NOT a private key or a
// mnemonic — never put a real one here. Change it to get a different account.
const seed = "anoma-pay-example-seed-do-not-use-with-real-funds";

/** Decrypts the indexer resources and aggregates the unspent ones per token. */
const getBalances = async (keyring: UserKeyring) => {
  const [configurations, encryptedResources] = await Promise.all([
    getConfigurations(),
    getEncryptedResources({
      privateKey: toHex(keyring.discoveryKeyPair.privateKey),
      publicKey: toHex(keyring.discoveryKeyPair.publicKey),
    }),
  ]);

  const networks = new Map(configurations.map(c => [c.chainId, c.chain]));
  const tokens = configurations.flatMap(config =>
    config.tokens.map(token => ({ ...token, network: config.chain }))
  );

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

const $ = <T extends Element>(selector: string, node?: ParentNode): T =>
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  (node ?? document).querySelector<T>(selector)!;

const status = $<HTMLParagraphElement>("#status");
const list = $<HTMLUListElement>("#balances");
const rowTemplate = $<HTMLTemplateElement>("#balance-row");

/** Clones the `#balance-row` template and fills in one token balance. */
const addBalanceRow = ({ token, formatted }: AggregatedTokenBalance) => {
  const row = rowTemplate.content.cloneNode(true) as DocumentFragment;
  $("[data-token]", row).textContent = `${token.symbol} · ${token.network}`;
  $("[data-amount]", row).textContent = formatted;
  list.append(row);
};

const main = async () => {
  await initSdk();

  const keyring = createUserKeyringFromIkm(
    isHex(seed) ? fromHex(seed) : stringToBytes(seed),
    "anoma-pay:keyring-seed"
  );

  $("#address").textContent = getPayAddressFromKeyring(keyring);

  const { balancesPerToken } = await getBalances(keyring);
  const balances = Object.values(balancesPerToken);

  status.textContent = balances.length === 0 ? "No balances yet" : "";
  balances.forEach(addBalanceRow);
};

main().catch((error: unknown) => {
  status.textContent = String(error);
  status.style.color = "crimson";
});
