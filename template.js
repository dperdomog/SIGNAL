import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { Connection, PublicKey } from "@solana/web3.js";

const METADATA_PROGRAM_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

const MIME_EXT = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

function fail(msg) {
  console.error(`\nError: ${msg}`);
  process.exit(1);
}

// Read a borsh string (u32 LE length prefix + bytes), stripping null padding.
function readString(buf, offset) {
  const len = buf.readUInt32LE(offset);
  const start = offset + 4;
  const raw = buf.subarray(start, start + len).toString("utf8");
  return { value: raw.replace(/\0+$/, "").trim(), next: start + len };
}

async function readOnchainMetadata(connection, mint) {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("metadata"), METADATA_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    METADATA_PROGRAM_ID
  );
  const account = await connection.getAccountInfo(pda);
  if (!account) fail(`No Metaplex metadata found for mint ${mint.toBase58()}`);

  const data = account.data;
  let offset = 1 + 32 + 32; // key + updateAuthority + mint
  const name = readString(data, offset);
  const symbol = readString(data, name.next);
  const uri = readString(data, symbol.next);
  return { name: name.value, symbol: symbol.value, uri: uri.value };
}

async function fetchOffchainJson(uri) {
  try {
    const res = await fetch(uri);
    if (!res.ok) return {};
    return await res.json();
  } catch {
    return {};
  }
}

async function downloadImage(imageUrl, destDir) {
  if (!imageUrl) return null;
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) return null;
    const mime = res.headers.get("content-type")?.split(";")[0]?.trim();
    const ext = MIME_EXT[mime] ?? (path.extname(new URL(imageUrl).pathname) || ".png");
    const dest = path.join(destDir, `template-image${ext}`);
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    return dest;
  } catch {
    return null;
  }
}

async function main() {
  const mintArg = process.argv[2];
  if (!mintArg) fail("Usage: node template.js <mint-address> [output.json]");
  const outPath = path.resolve(process.argv[3] ?? "token.json");

  let mint;
  try {
    mint = new PublicKey(mintArg);
  } catch {
    fail(`"${mintArg}" is not a valid mint address`);
  }

  const connection = new Connection(
    process.env.RPC_URL || "https://api.mainnet-beta.solana.com",
    "confirmed"
  );

  console.log(`Reading metadata for ${mint.toBase58()}...`);
  const onchain = await readOnchainMetadata(connection, mint);
  const offchain = await fetchOffchainJson(onchain.uri);

  const assetsDir = path.resolve("assets");
  fs.mkdirSync(assetsDir, { recursive: true });
  const imagePath = await downloadImage(offchain.image, assetsDir);
  if (imagePath) console.log(`Downloaded image -> ${path.relative(process.cwd(), imagePath)}`);
  else console.log("Could not download image — set the \"image\" field manually.");

  const template = {
    name: onchain.name,
    symbol: onchain.symbol,
    description: offchain.description ?? "",
    image: imagePath ? path.relative(process.cwd(), imagePath).replace(/\\/g, "/") : "assets/token.png",
    twitter: offchain.twitter ?? "",
    telegram: offchain.telegram ?? "",
    website: offchain.website ?? "",
    devBuySol: 0.01,
    slippagePercent: 10,
    priorityFeeSol: 0.0005,
  };

  fs.writeFileSync(outPath, JSON.stringify(template, null, 2) + "\n");

  console.log(`\nWrote template -> ${path.relative(process.cwd(), outPath)}`);
  console.log("\n  This is a STARTING POINT copied from an existing token.");
  console.log("  Before deploying, change the identity so you are not impersonating it:");
  console.log("    - name, symbol, description, image, and social links.");
  console.log("  Launching this as-is would be a lookalike/copycat token. Make it your own.");
}

main().catch((e) => fail(e.stack ?? String(e)));
