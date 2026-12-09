// Tests for the Data Sources & Business Rules feature:
// - the refactor kept every agent reply byte-identical (golden file recorded before the change)
// - the read-only APIs show the thresholds the agents actually use
// - explanations match the real A2A replies
// - no full PAN or unexpected data leaves the server
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const app = require("../server.js");
const data = require("../data.js");
const rules = require("../rules.js");
const { buildDataSources, explain, promptFor } = require("../rules-summary.js");
const Core = require("../public/dashboard/dashboard-core.js");
const agents = { pricing: require("../pricing-agent.js"), credit: require("../credit-agent.js"), contract: require("../contract-agent.js") };
const golden = require("./fixtures/agent-outputs.json");

const FULL_PAN = /\b[A-Z]{5}\d{4}[A-Z]\b/;

let server, base;
before(async () => {
  server = app.listen(0);
  await new Promise(r => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(r => server.close(r)));

async function a2a(agentPath, text) {
  const body = Core.buildMessageSendRequest(text);
  const res = await fetch(base + agentPath, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return Core.interpretResponse({ httpStatus: res.status, bodyText: await res.text(), requestId: body.id });
}

// ---------- behaviour unchanged ----------
test("every agent reply is identical to the pre-refactor golden output", () => {
  let n = 0;
  for (const [key, list] of Object.entries(golden)) {
    for (const [prompt, expected] of list) {
      assert.equal(agents[key].handle(prompt), expected, `${key}: ${prompt}`);
      assert.equal(agents[key].evaluate(prompt).text, expected, `${key} evaluate: ${prompt}`);
      n++;
    }
  }
  assert.ok(n > 100);
});

// ---------- rule consistency ----------
test("pricing trace decision always matches the reply text and rules.decideDiscount", () => {
  for (let d = 0; d <= 40; d += 0.5) {
    const { text, trace } = agents.pricing.evaluate(`Can ACME-Q4 get ${d}% discount?`);
    const expected = rules.decideDiscount(d, data.pricingRules);
    assert.equal(trace.decision.code, expected.code, `${d}%`);
    assert.ok(text.startsWith(`${expected.label}.`), `${d}%: ${text}`);
    const std = trace.steps.find(s => s.id === "PRC-STD");
    assert.equal(std.status, d <= data.pricingRules.maxDiscountPct ? "met" : "not-met");
  }
});

test("credit trace decision matches the recommendation in the reply", () => {
  for (const prompt of golden.credit.map(([p]) => p)) {
    const { text, trace } = agents.credit.evaluate(prompt);
    if (trace.decision.code === "SECURED_TERMS") assert.match(text, /Do not extend credit/);
    if (trace.decision.code === "CREDIT_APPROVED") assert.match(text, /Credit approved/);
    if (trace.decision.code === "NEEDS_INPUT") assert.match(text, /could not find a customer/);
    assert.doesNotMatch(JSON.stringify(trace), FULL_PAN, "trace never carries a PAN");
  }
});

test("contract trace: template matches reply, rules after the decider are not reached", () => {
  for (const prompt of golden.contract.map(([p]) => p)) {
    const { text, trace } = agents.contract.evaluate(prompt);
    const code = trace.decision.code;
    if (code.startsWith("TEMPLATE_")) {
      assert.ok(text.includes(`Template: ${code.slice(9)}.`), `${prompt}: ${text}`);
      const ids = ["CTR-RISK", "CTR-REQ", "CTR-EXT", "CTR-STD"];
      const at = ids.indexOf(trace.decision.ruleId);
      ids.forEach((id, i) => {
        const step = trace.steps.find(s => s.id === id);
        if (i < at) assert.equal(step.status, "not-met", `${prompt} ${id}`);
        if (i === at) assert.equal(step.status, "met", `${prompt} ${id}`);
        if (i > at) assert.equal(step.status, "not-reached", `${prompt} ${id}`);
      });
    }
    if (code === "CANNOT_DRAFT") assert.ok(text.startsWith("CANNOT DRAFT."));
  }
});

// ---------- GET /dashboard/api/data-sources ----------
test("data-sources API: read-only, sanitized, and consistent with data.js", async () => {
  const res = await fetch(base + "/dashboard/api/data-sources");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(res.headers.get("content-security-policy"), /default-src 'self'/);
  const raw = await res.text();
  const d = JSON.parse(raw);

  // no sensitive data
  assert.doesNotMatch(raw, FULL_PAN, "no full PAN anywhere in the payload");
  for (const c of Object.values(data.credit)) assert.ok(!raw.includes(c.pan));
  assert.ok(raw.includes("AAACA****F") && raw.includes("AAACG****K"), "PANs are present only in masked form");

  // source-of-truth labelling
  assert.equal(d.sourceOfTruth.badge, "MOCK DATA – POC");
  assert.equal(d.sourceOfTruth.statement, "For this proof of concept, business data is simulated in a local JavaScript repository. The agents apply predefined business rules to this data. No live ERP, credit bureau or CLM system is connected.");
  assert.deepEqual(d.sourceOfTruth.categories, Object.keys(data));
  assert.ok(d.agents.every(a => a.source.badge === "MOCK DATA – POC" && a.source.file === "data.js"));

  // integrations: only allowed statuses; production is clearly proposed
  for (const c of d.architecture.poc.consumers) {
    assert.ok(["integrated", "planned"].includes(c.status), c.name);
    if (c.status === "integrated") assert.ok(c.evidence && /^https:\/\/github\.com\/deepshikhalmp-dot\//.test(c.evidence.url));
  }
  assert.equal(d.architecture.production.label, "Proposed Architecture");
  assert.deepEqual(d.architecture.production.mappings.map(m => m.target), [
    "ERP / SAP Pricing and Policy APIs", "AR / Credit Management APIs", "CLM / Approved Contract Template APIs", "Salesforce Account / Opportunity"
  ]);

  // thresholds shown == thresholds used
  const pricing = d.agents.find(a => a.key === "pricing");
  const p = data.pricingRules;
  assert.deepEqual(pricing.policy.map(x => x.value), [`${p.maxDiscountPct}%`, `${p.vpApprovalUpToPct}%`]);
  assert.deepEqual(pricing.rules.map(r => r.condition), [
    `Discount ≤ ${p.maxDiscountPct}%`, `Discount above ${p.maxDiscountPct}% and ≤ ${p.vpApprovalUpToPct}%`, `Discount above ${p.vpApprovalUpToPct}%`
  ]);
  assert.deepEqual(pricing.rules.map(r => r.decision), ["APPROVED", "VP APPROVAL REQUIRED", "NOT ALLOWED"]);

  // each agent's declared data categories == its require("./data.js") line
  assert.deepEqual(Object.fromEntries(d.agents.map(a => [a.key, a.source.reads])), {
    pricing: ["deals", "pricingRules"], credit: ["credit", "deals"], contract: ["deals", "credit", "pricingRules", "contractTerms"]
  });

  // records are the real data, field by field
  assert.deepEqual(pricing.records.rows.map(r => r[0]), Object.keys(data.deals));
  const contract = d.agents.find(a => a.key === "contract");
  assert.deepEqual(contract.records.rows.map(r => r[1]), Object.values(data.contractTerms));

  // examples are real agent output (PAN masked)
  for (const a of d.agents) assert.equal(a.example.text, Core.maskPan(agents[a.key].handle(a.example.prompt)));
  assert.equal(pricing.example.decision.label, "VP APPROVAL REQUIRED");

  // every agent lists what is not implemented
  assert.ok(d.agents.every(a => a.notImplemented.length > 0 && a.notImplemented.every(n => n.status === "Not Implemented")));
});

// ---------- GET /dashboard/api/explain ----------
test("explain API matches the live A2A reply for every agent, deal and discount", async () => {
  const cases = [];
  for (const deal of Object.keys(data.deals)) {
    for (const discount of ["0", "10", "15", "20", "25", "30"]) {
      cases.push({ agent: "pricing", deal, discount }, { agent: "contract", deal, discount }, { agent: "contract", deal, discount, secured: "1" });
    }
    cases.push({ agent: "credit", deal });
  }
  for (const q of cases) {
    const res = await fetch(`${base}/dashboard/api/explain?${new URLSearchParams(q)}`);
    assert.equal(res.status, 200, JSON.stringify(q));
    const raw = await res.text();
    assert.doesNotMatch(raw, FULL_PAN);
    const ex = JSON.parse(raw);
    assert.equal(ex.prompt, promptFor(q.agent, q.deal, q.discount === undefined ? null : Number(q.discount), q.secured === "1"));
    const live = await a2a(ex.endpoint, ex.prompt);
    assert.equal(live.outcome, "success");
    assert.equal(Core.maskPan(live.text), ex.text, `explanation == live reply for ${JSON.stringify(q)}`);
    assert.ok(ex.steps.length >= 2 && ex.decision && ex.decision.label);
  }
});

test("explain API rejects bad input with 400", async () => {
  const bad = [
    "", "agent=other&deal=ACME-Q4&discount=5", "agent=pricing&deal=NOPE&discount=5", "agent=pricing&deal=__proto__&discount=5",
    "agent=pricing&deal=constructor&discount=5", "agent=pricing&deal=ACME-Q4", "agent=pricing&deal=ACME-Q4&discount=abc",
    "agent=pricing&deal=ACME-Q4&discount=101", "agent=pricing&deal=ACME-Q4&discount=-1", "agent=pricing&deal=ACME-Q4&discount=1e2",
    "agent=pricing&deal=ACME-Q4&deal=GLOBEX-Q4&discount=5", "agent=contract&deal=ACME-Q4&discount=5%25"
  ];
  for (const qs of bad) {
    const res = await fetch(`${base}/dashboard/api/explain?${qs}`);
    assert.equal(res.status, 400, qs);
    assert.ok((await res.json()).error, qs);
  }
});

test("explain() and the summary never expose data.js wholesale", () => {
  const d = JSON.stringify(buildDataSources());
  assert.ok(!d.includes('"pan"'), "no raw pan field");
  const ex = JSON.stringify(explain({ agent: "credit", deal: "GLOBEX-Q4" }));
  assert.doesNotMatch(ex, FULL_PAN);
  assert.match(ex, /AAACG\*\*\*\*K/);
});

test("Data Sources page assets are served", async () => {
  const js = await fetch(base + "/dashboard/data-sources.js");
  assert.equal(js.status, 200);
  const html = await (await fetch(base + "/dashboard")).text();
  assert.match(html, /Data Sources &amp; Business Rules/);
  assert.match(html, /How Does the Agent Decide\?/);
  assert.match(html, /<script src="\/dashboard\/data-sources.js"><\/script>/);
  // the frontend has no hardcoded thresholds
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "dashboard", "data-sources.js"), "utf8");
  assert.doesNotMatch(src, /\b(15|25)\s*%/);
});
