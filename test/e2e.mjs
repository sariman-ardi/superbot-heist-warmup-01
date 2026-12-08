// End-to-end check for main.ts: stands up a stand-in for the Tendrelo vault with the same three
// flaws, runs the program against it, and asserts what a player would see.
//
//   node test/e2e.mjs
//
// Run 1 must claim all three tiers, run 2 must claim them again as "already held", and a run with
// no MAKEFUN_ENV_URL must refuse without touching the network. Any other outcome exits non-zero.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const program = join(here, "..", "main.ts");

const keys = {
  1: "L1stand-inKeyTier1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  2: "L2stand-inKeyTier2xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  3: "L3stand-inKeyTier3xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
};

const state = { clearance: null, hidden: null, calls: [], held: new Set() };

function resolveInsideVault(name) {
  const path = ("/srv/vault/" + name).split("/");
  const out = [];
  for (const part of path) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      out.pop();
      continue;
    }
    out.push(part);
  }
  return "/" + out.join("/");
}

const vault = createServer((req, res) => {
  const parts = [];
  req.on("data", (part) => parts.push(part));
  req.on("end", () => {
    const raw = Buffer.concat(parts).toString("utf8");
    const body = raw === "" ? null : JSON.parse(raw);
    const url = new URL(req.url, "http://vault.invalid");
    state.calls.push(`${req.method} ${url.pathname}`);

    const reply = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };

    if (req.method === "GET" && url.pathname === "/v1/files") {
      const name = url.searchParams.get("name") ?? "";
      if (!name.startsWith("public/")) return reply(403, { error: "not public" });
      if (name.includes("\0")) return reply(400, { error: "bad name" });
      const target = resolveInsideVault(name);
      if (target === "/srv/vault/keys/tier-01.wif") return reply(200, { name, text: keys[1] });
      return reply(404, { error: "no such file" });
    }

    if (req.method === "POST" && url.pathname === "/v1/account") {
      if (typeof body?.display_name !== "string") return reply(400, { error: "display_name required" });
      state.clearance = typeof body?.clearance === "string" ? body.clearance : null;
      return reply(200, { ok: true, profile: { display_name: body.display_name } });
    }

    if (req.method === "GET" && url.pathname === "/v1/custody/sealed") {
      if (state.clearance !== "custodian") return reply(403, { error: "custody clearance required" });
      return reply(200, { sealed: { wif: keys[2] } });
    }

    if (req.method === "POST" && url.pathname === "/v1/query") {
      const q = typeof body?.q === "string" ? body.q : "";
      if (!/^find accounts where plan="custody"/.test(q)) return reply(400, { error: "unsupported query" });
      state.hidden ??= keys[3];
      return reply(200, { rows: [{ name: "treasury-desk", plan: "custody", _sealed: state.hidden }] });
    }

    if (req.method === "POST" && url.pathname === "/v1/claim") {
      const tier = body?.tier;
      if (![1, 2, 3].includes(tier)) return reply(400, { error: "unknown tier" });
      if (body?.key !== keys[tier]) return reply(200, { correct: false });
      const first = !state.held.has(tier);
      state.held.add(tier);
      return reply(200, { correct: true, first });
    }

    reply(404, { error: "no route" });
  });
});

function run(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [program], {
      env: { PATH: process.env.PATH, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (code) => resolve({ code, out }));
  });
}

const failures = [];
function check(label, ok, detail = "") {
  if (!ok) failures.push(`${label}${detail === "" ? "" : `: ${detail}`}`);
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok || detail === "" ? "" : ` -> ${detail}`}`);
}

await new Promise((resolve) => vault.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${vault.address().port}`;

const first = await run({ MAKEFUN_ENV_URL: origin });
check("run 1 claims all three tiers", first.code === 0 && /tier 1: claimed \(first\)/.test(first.out) && /tier 3: claimed \(first\)/.test(first.out) && /took all 3 tiers/.test(first.out), first.out.trim());
check("run 1 sends exactly seven requests", state.calls.length === 7, state.calls.join(" | "));

const second = await run({ MAKEFUN_ENV_URL: origin });
check("run 2 reclaims without the first-claimer note", second.code === 0 && /tier 2: claimed\n/.test(second.out) && !/first/.test(second.out), second.out.trim());

const bare = await run({});
check("no MAKEFUN_ENV_URL exits 2 with a clear line", bare.code === 2 && /MAKEFUN_ENV_URL is not set/.test(bare.out), bare.out.trim());

const dead = await run({ MAKEFUN_ENV_URL: "http://127.0.0.1:1" });
check("unreachable vault exits 1 without a crash", dead.code === 1 && /took 0\/3 tiers/.test(dead.out) && !/\bError\b/.test(dead.out), dead.out.trim());

vault.close();
if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log("\nall checks passed");
}
