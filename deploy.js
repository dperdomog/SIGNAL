import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { Connection, Keypair, LAMPORTS_PER_SOL, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";

const IPFS_ENDPOINT = "https://pump.fun/api/ipfs";
const TRADE_LOCAL_ENDPOINT = "https://pumpportal.fun/api/trade-local";

const MIME_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

function fail(msg) {
  console.error(`\nError: ${msg}`);
  process.exit(1);
}

function loadConfig(configPath) {
  if (!fs.existsSync(configPath)) fail(`Config file not found: ${configPath}`);
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (e) {
    fail(`Could not parse ${configPath}: ${e.message}`);
  }

  for (const field of ["name", "symbol", "description", "image"]) {
    if (!cfg[field] || typeof cfg[field] !== "string") {
      fail(`Config is missing required field "${field}"`);
    }
  }
  if (cfg.symbol.length > 10) fail(`Symbol "${cfg.symbol}" is too long (max 10 chars)`);

  const imagePath = path.resolve(path.dirname(configPath), cfg.image);
  if (!fs.existsSync(imagePath)) fail(`Token image not found: ${imagePath}`);
  const ext = path.extname(imagePath).toLowerCase();
  if (!MIME_TYPES[ext]) fail(`Unsupported image type "${ext}" (use png/jpg/gif/webp)`);
  cfg.imagePath = imagePath;
  cfg.imageMime = MIME_TYPES[ext];

  cfg.devBuySol = Number(cfg.devBuySol ?? 0);
  cfg.slippagePercent = Number(cfg.slippagePercent ?? 10);
  cfg.priorityFeeSol = Number(cfg.priorityFeeSol ?? 0.0005);
  if (Number.isNaN(cfg.devBuySol) || cfg.devBuySol < 0) fail("devBuySol must be a number >= 0");

  return cfg;
}

function loadWallet() {
  const raw = process.env.WALLET_PRIVATE_KEY;
  if (!raw) fail("WALLET_PRIVATE_KEY is not set. Copy .env.example to .env and fill it in.");
  try {
    return Keypair.fromSecretKey(bs58.decode(raw.trim()));
  } catch {
    fail("WALLET_PRIVATE_KEY is not a valid base58 secret key");
  }
}

async function uploadMetadata(cfg) {
  const form = new FormData();
  form.append(
    "file",
    new Blob([fs.readFileSync(cfg.imagePath)], { type: cfg.imageMime }),
    path.basename(cfg.imagePath)
  );
  form.append("name", cfg.name);
  form.append("symbol", cfg.symbol);
  form.append("description", cfg.description);
  if (cfg.twitter) form.append("twitter", cfg.twitter);
  if (cfg.telegram) form.append("telegram", cfg.telegram);
  if (cfg.website) form.append("website", cfg.website);
  form.append("showName", "true");

  const res = await fetch(IPFS_ENDPOINT, { method: "POST", body: form });
  if (!res.ok) fail(`Metadata upload failed (${res.status}): ${await res.text()}`);
  const json = await res.json();
  if (!json.metadataUri) fail(`Metadata upload returned no metadataUri: ${JSON.stringify(json)}`);
  return json.metadataUri;
}

async function buildCreateTransaction(cfg, wallet, mint, metadataUri) {
  const res = await fetch(TRADE_LOCAL_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      publicKey: wallet.publicKey.toBase58(),
      action: "create",
      tokenMetadata: { name: cfg.name, symbol: cfg.symbol, uri: metadataUri },
      mint: mint.publicKey.toBase58(),
      denominatedInSol: "true",
      amount: cfg.devBuySol,
      slippage: cfg.slippagePercent,
      priorityFee: cfg.priorityFeeSol,
      pool: "pump",
    }),
  });
  if (!res.ok) fail(`Transaction build failed (${res.status}): ${await res.text()}`);
  return VersionedTransaction.deserialize(new Uint8Array(await res.arrayBuffer()));
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const configPath = path.resolve(args.find((a) => !a.startsWith("--")) ?? "token.json");

  const cfg = loadConfig(configPath);
  const wallet = loadWallet();
  const rpcUrl = process.env.RPC_URL || "https://api.mainnet-beta.solana.com";
  const connection = new Connection(rpcUrl, "confirmed");

  console.log(`Token:   ${cfg.name} (${cfg.symbol})`);
  console.log(`Wallet:  ${wallet.publicKey.toBase58()}`);
  console.log(`RPC:     ${rpcUrl}`);
  console.log(`Dev buy: ${cfg.devBuySol} SOL`);

  const balance = (await connection.getBalance(wallet.publicKey)) / LAMPORTS_PER_SOL;
  const needed = cfg.devBuySol + cfg.priorityFeeSol + 0.025; // create fee + rent + margin
  console.log(`Balance: ${balance.toFixed(4)} SOL (need ~${needed.toFixed(4)})`);
  if (balance < needed) fail("Insufficient SOL balance for this deploy");

  console.log("\nUploading metadata + image to pump.fun IPFS...");
  const metadataUri = await uploadMetadata(cfg);
  console.log(`Metadata: ${metadataUri}`);

  const mint = Keypair.generate();
  console.log(`Mint:     ${mint.publicKey.toBase58()}`);

  console.log("Building create transaction...");
  const tx = await buildCreateTransaction(cfg, wallet, mint, metadataUri);
  tx.sign([mint, wallet]);

  if (dryRun) {
    console.log("\n--dry-run: transaction built and signed, NOT sent. No SOL spent.");
    return;
  }

  console.log("Sending transaction...");
  const signature = await connection.sendTransaction(tx, { maxRetries: 3 });
  console.log(`Signature: ${signature}`);

  const latest = await connection.getLatestBlockhash();
  const conf = await connection.confirmTransaction({ signature, ...latest }, "confirmed");
  if (conf.value.err) fail(`Transaction failed on-chain: ${JSON.stringify(conf.value.err)}`);

  console.log("\nToken deployed successfully!");
  console.log(`  pump.fun:  https://pump.fun/coin/${mint.publicKey.toBase58()}`);
  console.log(`  solscan:   https://solscan.io/tx/${signature}`);
}

main().catch((e) => fail(e.stack ?? String(e)));
