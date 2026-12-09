// Integration tests: start the real Express app on a random port and call it over HTTP.
// Covers the existing A2A routes (regression) and the new /dashboard routes.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const app = require("../server.js");
const Core = require("../public/dashboard/dashboard-core.js");

let server, base;
before(async () => {
  server = app.listen(0);
  await new Promise(r => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(r => server.close(r)));

async function send(agentPath, text) {
  const body = Core.buildMessageSendRequest(text);
  const res = await fetch(base + agentPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const raw = await res.text();
  return { res, body, raw, json: JSON.parse(raw) };
}

// ---------- existing routes (must be unchanged) ----------
test("GET / lists the three agents", async () => {
  const json = await (await fetch(base + "/")).json();
  assert.equal(json.service, "Deal Desk mock agents");
  assert.deepEqual(json.agents.map(a => a.name), ["Pricing Agent", "Credit Agent", "Contract Agent"]);
  assert.equal(json.agents[0].agentCard, `${base}/pricing/.well-known/agent-card.json`);
});

test("GET /health", async () => {
  assert.deepEqual(await (await fetch(base + "/health")).json(), { status: "UP" });
});

for (const name of ["pricing", "credit", "contract"]) {
  test(`${name} Agent Card is identical to the registered copy in agent-cards/`, async () => {
    const live = await (await fetch(`${base}/${name}/.well-known/agent-card.json`)).json();
    const registered = fs.readFileSync(path.join(__dirname, "..", "agent-cards", `${name}-agent-card.json`), "utf8")
      .replaceAll("https://deal-desk-agents.onrender.com", base);
    assert.deepEqual(live, JSON.parse(registered));
  });
}

const SCENARIOS = [
  ["/pricing", "Can ACME-Q4 get 20% discount?", t => t.startsWith("VP APPROVAL REQUIRED.")],
  ["/pricing", "Can ACME-Q4 get 10% discount?", t => t.startsWith("APPROVED.")],
  ["/credit", "Check credit for Acme Retail", t => t.includes("credit risk LOW") && t.includes("Credit approved")],
  ["/credit", "Credit check for GLOBEX-Q4", t => t.includes("credit risk HIGH") && t.includes("Do not extend credit")],
  ["/contract", "Draft contract for ACME-Q4 with 20% discount", t => t.startsWith("CONTRACT DRAFT CTR-ACME-Q4-20") && t.includes("Template: EXTENDED")],
  ["/contract", "Draft contract for ACME-Q4 with 15% discount", t => t.startsWith("CONTRACT DRAFT CTR-ACME-Q4-15") && t.includes("Template: STANDARD")]
];

for (const [agentPath, text, expect] of SCENARIOS) {
  test(`dashboard scenario ${agentPath}: "${text}"`, async () => {
    const { res, body, raw } = await send(agentPath, text);
    assert.equal(res.status, 200);
    const v = Core.interpretResponse({ httpStatus: res.status, bodyText: raw, requestId: body.id });
    assert.equal(v.outcome, "success", v.message);
    assert.equal(v.kind, "message");
    assert.ok(v.checks.idMatch && v.checks.jsonrpc);
    assert.equal(v.json.result.role, "agent");
    assert.ok(expect(v.text), v.text);
    const parsed = Core.parseBusiness(agentPath, v.text);
    assert.ok(parsed.headline, "business view has a headline");
    assert.ok(parsed.fields.length >= 3, "business view has fields");
  });
}

test("A2A errors keep JSON-RPC format", async () => {
  const unsupported = await (await fetch(base + "/pricing", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "p1", method: "dashboard/ping" })
  })).json();
  assert.deepEqual(unsupported, { jsonrpc: "2.0", id: "p1", error: { code: -32601, message: "Method not supported: dashboard/ping" } });

  const empty = await send("/credit", "");
  assert.equal(empty.json.error.code, -32602);
  const v = Core.interpretResponse({ httpStatus: empty.res.status, bodyText: empty.raw, requestId: empty.body.id });
  assert.equal(v.outcome, "a2a-error");
  assert.equal(v.ok, false);

  const bad = await fetch(base + "/contract", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json" });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, -32700);
});

// ---------- new dashboard routes ----------
test("GET /dashboard serves the console with a strict CSP", async () => {
  for (const p of ["/dashboard", "/dashboard/"]) {
    const res = await fetch(base + p, { redirect: "manual" });
    assert.equal(res.status, 200, p);
    assert.match(res.headers.get("content-type"), /text\/html/);
    const csp = res.headers.get("content-security-policy");
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /connect-src 'self'/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const html = await res.text();
    assert.match(html, /Sales Deal Desk/);
    assert.match(html, /A2A Multi-Agent Testing &amp; Monitoring Console/);
    assert.doesNotMatch(html, /<script>(?!<\/script>)/, "no inline scripts");
  }
});

test("dashboard assets are served", async () => {
  for (const [p, type] of [["/dashboard/app.js", /javascript/], ["/dashboard/dashboard-core.js", /javascript/], ["/dashboard/dashboard.css", /text\/css/]]) {
    const res = await fetch(base + p);
    assert.equal(res.status, 200, p);
    assert.match(res.headers.get("content-type"), type, p);
  }
});

test("GET /dashboard/api/info reports the runtime", async () => {
  const res = await fetch(base + "/dashboard/api/info");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const info = await res.json();
  assert.equal(info.environment, process.env.RENDER === "true" ? "Render Cloud" : "Local");
  assert.equal(info.runtime, `Node.js ${process.version}`);
  assert.ok(Number.isInteger(info.uptimeSeconds));
});

test("dashboard does not expose files outside public/dashboard", async () => {
  for (const p of ["/dashboard/../server.js", "/dashboard/%2e%2e/server.js", "/dashboard/..%2Fdata.js", "/dashboard/nope.js"]) {
    const res = await fetch(base + p);
    const text = await res.text();
    assert.notEqual(res.status, 200, p);
    assert.doesNotMatch(text, /require\(/, p);
  }
});
