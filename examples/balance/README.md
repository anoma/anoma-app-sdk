# Build on AnomaPay

A small web app that derives an AnomaPay account from a seed and shows its
private balances. Copy this folder out of the repository and use it as a
starting point: it installs the SDK from npm.

```bash
npm install
npm run dev
```

Change the `seed` in [`src/main.ts`](./src/main.ts) to get your own account.
It is any string, not a private key or a mnemonic. The committed one is public,
so anyone can spend what is sent to it.

To see a balance, send a small amount from [anomapay.app](https://anomapay.app)
to the address on the page, then reload. The indexer scans the chains in the
background, so the first load of a new account can say "No balances yet".

## How it works

The [SDK](https://github.com/anoma/anoma-app-sdk) does the cryptography on the device: keys,
addresses, decryption, and building and signing transfers. It makes no network
calls. Two services do the rest:

- **Indexer**: finds the resources (private notes) that belong to an account.
- **Backend**: generates the zero-knowledge proofs, submits the transaction and
  pays its gas. The fee of the transfer covers that.

| File                                   | Content                                    |
| -------------------------------------- | ------------------------------------------ |
| [`src/api.ts`](./src/api.ts)           | The HTTP calls to both services            |
| [`src/main.ts`](./src/main.ts)         | Account, address and balances              |
| [`src/transfer.ts`](./src/transfer.ts) | Builds a private transfer. No page uses it |

A balance is the sum of the resources you own and haven't spent. The indexer
returns them encrypted, the SDK decrypts them and computes the nullifier of
each one, and a resource is spent once its nullifier is on chain.

## Send a transfer

```ts
const configurations = await getConfigurations();
const config = configurations.find(c => c.chain === "bsc")!;
const token = config.tokens.find(t => t.symbol === "USDC")!;
const { resources } = await getBalances(keyring);

const { parameters, fee } = await prepareTransfer({
  keyring,
  config,
  resources,
  token: { ...token, network: config.chain },
  payAddress: "<receiver's AnomaPay address>",
  quantity: parseUnits("0.1", token.decimals),
});

// Moves funds. Show the fee and ask the user first.
const { requestId } = await submitTransfer(config.chain, parameters);
```

Poll `getTransactionResult(requestId)` until `status` is `completed` or
`failed`.

- The fee is paid in the token you send, on top of `quantity`.
- The backend refuses to estimate a transfer to your own address.
- To withdraw to a wallet, use a receiver of type `EvmAddress` with an
  `address`. The fee is then at least a percentage of the amount.
- Token decimals differ between chains: USDC has 18 on BSC and 6 on Base. Read
  them from the configuration.

## Services

- Backend: `https://pay.v2.prod.heliax.app`
- Indexer: `https://galileo.v2.prod.heliax.app`

They need no API key and accept browser requests from any origin. They come with
no uptime or compatibility guarantee, may limit your request rate, and may
answer `451` in some countries.

There is no test network: every transfer moves real tokens, so start with a
small amount. In December 2026 the fee was about $0.005 on Base and $0.013 on
BSC.

## What the services learn

- The indexer gets the private discovery key. It can tell which resources are
  yours, but can't read or spend them.
- The backend gets the content of each transfer you submit, because it generates
  the proof. It can't change a transfer, which your key signs.

Never send the authority or encryption private keys anywhere.
