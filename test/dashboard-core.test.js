// Unit tests for the dashboard's protocol + parsing core (public/dashboard/dashboard-core.js).
// Business parsers are fed the agents' real output, produced by their handle() functions.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../public/dashboard/dashboard-core.js");
const pricing = require("../pricing-agent.js");
const credit = require("../credit-agent.js");
const contract = require("../contract-agent.js");

const get = (fields, label) => fields.find(f => f.label === label)?.value;

test("buildMessageSendRequest follows A2A 0.3.0 message/send", () => {
  const a = Core.buildMessageSendRequest("Can ACME-Q4 get 20% discount?");
  const b = Core.buildMessageSendRequest("Can ACME-Q4 get 20% discount?");
  assert.equal(a.jsonrpc, "2.0");
  assert.equal(a.method, "message/send");
  assert.equal(a.params.message.role, "user");
  assert.equal(a.params.message.kind, "message");
  assert.deepEqual(a.params.message.parts, [{ kind: "text", text: "Can ACME-Q4 get 20% discount?" }]);
  assert.match(a.id, /^[0-9a-f-]{36}$/);
  assert.notEqual(a.id, b.id, "new JSON-RPC id per call");
  assert.notEqual(a.params.message.messageId, b.params.message.messageId, "new messageId per call");
  assert.notEqual(a.id, a.params.message.messageId);
});

test("validatePrompt", () => {
  assert.equal(Core.validatePrompt("   ").ok, false);
  assert.equal(Core.validatePrompt(null).ok, false);
  assert.equal(Core.validatePrompt("x".repeat(1001)).ok, false);
  assert.deepEqual(Core.validatePrompt("  hi  "), { ok: true, text: "hi" });
});

test("interpretResponse: message result", () => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: "r1", result: { kind: "message", role: "agent", messageId: "m", parts: [{ kind: "text", text: "hello" }] } });
  const v = Core.interpretResponse({ httpStatus: 200, bodyText: body, requestId: "r1" });
  assert.equal(v.ok, true);
  assert.equal(v.text, "hello");
});

test("interpretResponse: task with artifacts, status message, and failed state", () => {
  const task = state => JSON.stringify({ jsonrpc: "2.0", id: "r2", result: {
    kind: "task", id: "t", contextId: "c",
    status: { state, message: { kind: "message", role: "agent", messageId: "s", parts: [{ kind: "text", text: "status note" }] } },
    artifacts: [{ artifactId: "a", parts: [{ kind: "text", text: "artifact text" }, { kind: "data", data: { x: 1 } }] }]
  } });
  const ok = Core.interpretResponse({ httpStatus: 200, bodyText: task("completed"), requestId: "r2" });
  assert.equal(ok.ok, true);
  assert.equal(ok.taskState, "completed");
  assert.deepEqual(ok.texts, ["artifact text", '{\n  "x": 1\n}', "status note"]);
  const failed = Core.interpretResponse({ httpStatus: 200, bodyText: task("failed"), requestId: "r2" });
  assert.equal(failed.ok, false);
  assert.equal(failed.outcome, "task-failed");
});

test("interpretResponse never reports success for bad responses", () => {
  const cases = [
    [{ httpStatus: 200, bodyText: "<html>oops</html>" }, "invalid-json"],
    [{ httpStatus: 502, bodyText: "<html>Bad gateway</html>" }, "http-error"],
    [{ httpStatus: 200, bodyText: JSON.stringify({ jsonrpc: "2.0", id: "r", error: { code: -32601, message: "nope" } }) }, "a2a-error"],
    [{ httpStatus: 200, bodyText: JSON.stringify({ jsonrpc: "2.0", id: "other", result: { kind: "message", parts: [] } }) }, "invalid-envelope"],
    [{ httpStatus: 200, bodyText: JSON.stringify({ id: "r", result: { kind: "message", parts: [] } }) }, "invalid-envelope"],
    [{ httpStatus: 200, bodyText: JSON.stringify({ jsonrpc: "2.0", id: "r" }) }, "invalid-envelope"],
    [{ httpStatus: 200, bodyText: "[]" }, "invalid-envelope"],
    [{ httpStatus: 500, bodyText: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } }) }, "a2a-error"]
  ];
  for (const [input, outcome] of cases) {
    const v = Core.interpretResponse({ requestId: "r", ...input });
    assert.equal(v.ok, false, input.bodyText);
    assert.equal(v.outcome, outcome, input.bodyText);
  }
});

test("pricing parser reads real agent replies", () => {
  const vp = Core.parsePricing(pricing.handle("Can ACME-Q4 get 20% discount?"));
  assert.deepEqual(vp.headline, { label: "VP APPROVAL REQUIRED", tone: "warn" });
  assert.equal(get(vp.fields, "Requested discount"), "20%");
  assert.equal(get(vp.fields, "Margin impact"), "35% → 18.8%");
  assert.equal(get(vp.fields, "Rep approval limit"), "15%");
  assert.equal(get(vp.fields, "Maximum allowed discount"), "25% (with VP approval)");
  assert.equal(get(vp.fields, "Approval requirement"), "Above the 15% rep limit; VP can approve up to 25%");

  const ok = Core.parsePricing(pricing.handle("Can ACME-Q4 get 10% discount?"));
  assert.equal(ok.headline.label, "APPROVED");
  assert.equal(get(ok.fields, "Maximum allowed discount"), undefined, "not in the reply, so not shown");

  const no = Core.parsePricing(pricing.handle("Can ACME-Q4 get 30% discount?"));
  assert.equal(no.headline.label, "NOT ALLOWED");

  const info = Core.parsePricing(pricing.handle("Tell me about ACME-Q4"));
  assert.equal(info.headline.label, "Deal information");
  assert.equal(get(info.fields, "Current margin"), "35%");

  const unknown = Core.parsePricing(pricing.handle("Can FOO get 5%?"));
  assert.equal(unknown.headline.label, "More information needed");
  assert.equal(unknown.fields.length, 0);
});

test("credit parser reads real agent replies and masks PAN", () => {
  const acme = Core.parseCredit(credit.handle("Check credit for Acme Retail"));
  assert.equal(acme.headline.label, "CREDIT APPROVED");
  assert.equal(get(acme.fields, "Customer"), "Acme Retail");
  assert.equal(get(acme.fields, "Risk level"), "LOW");
  assert.equal(get(acme.fields, "Credit limit"), "₹80,00,000");
  assert.match(get(acme.fields, "Credit limit check"), /within the limit/);
  assert.equal(get(acme.fields, "PAN (masked in this view)"), "AAACA****F");

  const globex = Core.parseCredit(credit.handle("Credit check for GLOBEX-Q4"));
  assert.equal(globex.headline.label, "SECURED TERMS ADVISED");
  assert.equal(get(globex.fields, "Risk level"), "HIGH");
  assert.match(get(globex.fields, "Credit limit check"), /exceeds the limit/);

  assert.equal(Core.maskPan("PAN: AAACG5678K."), "PAN: AAACG****K.");
});

test("contract parser reads real agent replies", () => {
  const ext = Core.parseContract(contract.handle("Draft contract for ACME-Q4 with 20% discount"));
  assert.equal(ext.headline.label, "DRAFT READY");
  assert.equal(get(ext.fields, "Draft ID"), "CTR-ACME-Q4-20");
  assert.equal(get(ext.fields, "Contract template"), "EXTENDED");
  assert.equal(get(ext.fields, "Final price"), "₹40,00,000");
  assert.equal(get(ext.fields, "Suggested terms"), "3-year commitment, annual billing, price lock for 3 years");

  const std = Core.parseContract(contract.handle("Draft contract for ACME-Q4 with 15% discount"));
  assert.equal(get(std.fields, "Contract template"), "STANDARD");
  assert.equal(get(std.fields, "Final price"), "₹42,50,000");

  const refused = Core.parseContract(contract.handle("Draft contract for ACME-Q4 with 30% discount"));
  assert.equal(refused.headline.label, "CANNOT DRAFT");
  assert.equal(get(refused.fields, "Policy maximum"), "25%");
});

test("parseBusiness returns nothing for unknown agents or empty text", () => {
  assert.deepEqual(Core.parseBusiness("/other", "APPROVED."), { headline: null, fields: [] });
  assert.deepEqual(Core.parseBusiness("/pricing", ""), { headline: null, fields: [] });
});
