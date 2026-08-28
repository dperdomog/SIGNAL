// executor.mjs — guarded on-chain actions for the entity.
//
// SAFETY MODEL (read before enabling):
//  - The model NEVER sees or holds the private key, and NEVER chooses a raw address.
//    It proposes an intent with a target *label* (e.g. "burn"); the server maps the
//    label -> address from trusted config. Unknown labels are rejected.
//  - The key lives ONLY in EXECUTOR_PRIVATE_KEY (server env). It is never logged,
//    never sent to a browser, never placed in a prompt, never broadcast.
//  - Every action is bounded: allowlist of destinations, max SOL per action, max SOL
//    per UTC day, and a cooldown between real sends.
//  - Ships DISABLED and DRY-RUN by default. Nothing moves until you deliberately arm it.
//  - Default requires human approval (POST /admin/approve). EXECUTOR_AUTO can auto-run
//    within the caps, but is off by default.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bool = (v, d = false) => (v == null ? d : /^(1|true|yes|on)$/i.test(String(v)));
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

const ENABLED = bool(process.env.EXECUTOR_ENABLED, false);
const AUTO = bool(process.env.EXECUTOR_AUTO, false);
const DRY = bool(process.env.EXECUTOR_DRY_RUN, true);
const RPC_URL = process.env.RPC_URL || "https://api.mainnet-beta.solana.com";
const MAX_SOL = num(process.env.EXECUTOR_MAX_SOL, 0.05);
const DAILY_SOL = num(process.env.EXECUTOR_DAILY_SOL, 0.2);
const COOLDOWN_MS = num(process.env.EXECUTOR_COOLDOWN_MS, 3600000);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";
const SECRET = process.env.EXECUTOR_PRIVATE_KEY || "";
const LEDGER_FILE = process.env.EXECUTOR_FILE
  || path.join(path.dirname(process.env.STATE_FILE || path.join(__dirname, "state.json")), "executor.json");

// allowlist "label:address,label2:address2" -> { label: address }. labels are all the model ever sees.
const ALLOW = {};
for (const part of String(process.env.EXECUTOR_ALLOWLIST || "").split(",")) {
  const s = part.trim(); if (!s) continue;
  const i = s.indexOf(":"); if (i < 1) continue;
  const label = s.slice(0, i).trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  const addr = s.slice(i + 1).trim();
  if (label && addr) ALLOW[label] = addr;
}

function dayKey() { return new Date().toISOString().slice(0, 10); }
let ledger = { day: dayKey(), spentSol: 0, lastExecAt: 0, seq: 0, pending: [], history: [] };
try { fs.mkdirSync(path.dirname(LEDGER_FILE), { recursive: true }); } catch {}
try { if (fs.existsSync(LEDGER_FILE)) ledger = Object.assign(ledger, JSON.parse(fs.readFileSync(LEDGER_FILE, "utf8"))); } catch {}
function rollDay() { const d = dayKey(); if (d !== ledger.day) { ledger.day = d; ledger.spentSol = 0; } }
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => { try { fs.writeFileSync(LEDGER_FILE, JSON.stringify(ledger)); } catch {} }, 400); }

let _pubkey = null; // wallet public key is safe to show; derived lazily, key never leaves this module
async function walletPubkey() {
  if (_pubkey !== null) return _pubkey;
  _pubkey = "";
  if (SECRET) {
    try { const bs58 = (await import("bs58")).default; const web3 = await import("@solana/web3.js");
      _pubkey = web3.Keypair.fromSecretKey(bs58.decode(SECRET)).publicKey.toBase58(); } catch {}
  }
  return _pubkey;
}

export function enabled() { return ENABLED && Object.keys(ALLOW).length > 0; }
export function targets() { return Object.keys(ALLOW); }           // labels only — never addresses
export function caps() { return { maxSol: MAX_SOL, dailySol: DAILY_SOL }; }
export function checkAdmin(token) { return !!ADMIN_TOKEN && token === ADMIN_TOKEN; }
export function pending() { return ledger.pending.slice(); }
export function history() { return ledger.history.slice(0, 50); }
export async function status() {
  rollDay();
  return { enabled: enabled(), auto: AUTO, dryRun: DRY, wallet: await walletPubkey(), targets: targets(),
    maxSol: MAX_SOL, dailySol: DAILY_SOL, spentToday: ledger.spentSol, cooldownMs: COOLDOWN_MS,
    pending: ledger.pending.length, configured: !!SECRET && targets().length > 0 };
}

function guard(intent) {
  rollDay();
  if (!enabled()) return "executor_disabled";
  if (!SECRET) return "no_wallet_key";
  if (intent.action !== "tip") return "unknown_action";
  const label = String(intent.target || "").toLowerCase();
  if (!ALLOW[label]) return "target_not_allowlisted";
  const amt = Number(intent.amountSol);
  if (!(amt > 0)) return "bad_amount";
  if (amt > MAX_SOL) return "exceeds_max_per_action";
  if (ledger.spentSol + amt > DAILY_SOL) return "exceeds_daily_cap";
  return null;
}

// the model proposes; returns { status:"executed"|"queued"|"rejected", id?, reason?, sig?, dryRun? }
export async function propose(intent) {
  const g = guard(intent);
  if (g) return { status: "rejected", reason: g };
  const rec = { id: "i" + (++ledger.seq), action: "tip", target: String(intent.target).toLowerCase(),
    amountSol: Number(intent.amountSol), reason: String(intent.reason || "").slice(0, 160), at: Date.now() };
  if (AUTO) {
    if (Date.now() - ledger.lastExecAt < COOLDOWN_MS) { ledger.pending.push(rec); save(); return { status: "queued", id: rec.id, reason: "cooldown_active" }; }
    const r = await execute(rec);
    return r.ok ? { status: "executed", id: rec.id, sig: r.sig, dryRun: r.dryRun } : { status: "queued", id: rec.id, reason: r.error };
  }
  ledger.pending.push(rec); save();
  return { status: "queued", id: rec.id };
}

async function execute(rec) {
  const g = guard(rec); if (g) return { ok: false, error: g };
  const addr = ALLOW[rec.target];
  try {
    const bs58 = (await import("bs58")).default; const web3 = await import("@solana/web3.js");
    const kp = web3.Keypair.fromSecretKey(bs58.decode(SECRET));
    const conn = new web3.Connection(RPC_URL, "confirmed");
    const lamports = Math.round(rec.amountSol * web3.LAMPORTS_PER_SOL);
    const tx = new web3.Transaction().add(web3.SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: new web3.PublicKey(addr), lamports }));
    if (DRY) {
      tx.feePayer = kp.publicKey; tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
      const sim = await conn.simulateTransaction(tx);
      const ok = !sim.value.err;
      finalize(rec, ok, ok ? "DRYRUN" : JSON.stringify(sim.value.err), true);
      return { ok, sig: null, dryRun: true, error: ok ? null : "sim_failed" };
    }
    const sig = await web3.sendAndConfirmTransaction(conn, tx, [kp], { commitment: "confirmed" });
    finalize(rec, true, sig, false);
    return { ok: true, sig, dryRun: false };
  } catch (e) {
    finalize(rec, false, String(e.message || e).slice(0, 200), DRY);
    return { ok: false, error: "send_failed", dryRun: DRY };
  }
}

function finalize(rec, ok, note, dry) {
  if (ok && !dry) { ledger.spentSol += rec.amountSol; ledger.lastExecAt = Date.now(); }
  ledger.pending = ledger.pending.filter((p) => p.id !== rec.id);
  ledger.history.unshift({ ...rec, ok, dry, note, done: Date.now() });
  if (ledger.history.length > 200) ledger.history.length = 200;
  save();
}

// admin (human) approval path
export async function approve(id) {
  const rec = ledger.pending.find((p) => p.id === id);
  if (!rec) return { ok: false, error: "not_found" };
  if (!DRY && Date.now() - ledger.lastExecAt < COOLDOWN_MS) return { ok: false, error: "cooldown_active" };
  return await execute(rec);
}
export function reject(id) {
  const rec = ledger.pending.find((p) => p.id === id);
  ledger.pending = ledger.pending.filter((p) => p.id !== id);
  if (rec) { ledger.history.unshift({ ...rec, ok: false, dry: DRY, note: "rejected", done: Date.now() }); save(); }
  return { ok: !!rec };
}
