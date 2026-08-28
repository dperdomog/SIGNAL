# pump.fun Token Deployer

Config-driven CLI that deploys a token on [pump.fun](https://pump.fun) from the command line.

How it works:

1. Uploads your image + metadata to pump.fun's IPFS endpoint.
2. Asks PumpPortal's **local transaction API** to build the `create` transaction
   (your private key is never sent anywhere — signing happens on your machine).
3. Signs with your wallet + a freshly generated mint keypair and submits to your RPC.

## Setup

```powershell
npm install
copy .env.example .env    # then paste your wallet's base58 private key into .env
```

Put your token image at `assets/token.png` (or point `image` in `token.json` anywhere else).

## Configure

Edit `token.json`:

| Field | Meaning |
|---|---|
| `name` / `symbol` / `description` | Token metadata (symbol max 10 chars) |
| `image` | Path to png/jpg/gif/webp, relative to the config file |
| `twitter` / `telegram` / `website` | Optional social links |
| `devBuySol` | SOL amount of your initial buy in the same transaction (0 = create only) |
| `slippagePercent` | Slippage for the dev buy |
| `priorityFeeSol` | Priority fee for faster inclusion |

## Start from an existing token (template)

Pull an existing token's metadata into a ready-to-edit `token.json`:

```powershell
node template.js <mint-address>              # writes token.json + downloads image to assets/
node template.js <mint-address> other.json   # write to a different file
```

It reads the token's on-chain Metaplex metadata and off-chain JSON (description, socials,
image). **This is a starting point, not a clone** — change `name`, `symbol`, `description`,
`image`, and socials into your own token before deploying. Launching it unchanged would be an
impersonating lookalike, which is exactly the copycat-scam pattern to avoid.

## Deploy

```powershell
npm run dry-run    # builds + signs the transaction but does NOT send it
npm run deploy     # deploys for real (mainnet, real SOL)
node deploy.js path\to\other-token.json   # use a different config
```

On success it prints the mint address, the pump.fun page URL, and the Solscan link.

## Notes & warnings

- **Mainnet only.** pump.fun has no devnet — every real run spends real SOL
  (pump.fun's create fee ≈ 0.02 SOL + your dev buy + network fees). Use `--dry-run` first.
- Use a **dedicated hot wallet** holding only what you intend to spend. Never commit `.env`.
- PumpPortal's local-transaction API charges a small fee on the bundled dev buy (see their docs).
- One token per run, on purpose. You are responsible for what you launch — securities/market
  rules apply to token launches in most jurisdictions.
