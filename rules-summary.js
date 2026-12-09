// Rules summary – the sanitized, read-only view of data sources and business rules
// behind the dashboard's "Data Sources & Business Rules" tab.
//
//   GET /dashboard/api/data-sources  → buildDataSources()
//   GET /dashboard/api/explain       → explain(query)
//
// Everything is derived at request time from data.js, rules.js and the agents'
// own evaluate() functions, so the page cannot drift from what the agents run.
// data.js is never sent whole: fields are picked one by one and PANs are masked.
const fs = require("fs");
const path = require("path");
const data = require("./data.js");
const { rupees, RULES, NOT_IMPLEMENTED } = require("./rules.js");
const { maskPan } = require("./public/dashboard/dashboard-core.js");

const AGENTS = {
  pricing: { module: require("./pricing-agent.js"), file: "pricing-agent.js" },
  credit: { module: require("./credit-agent.js"), file: "credit-agent.js" },
  contract: { module: require("./contract-agent.js"), file: "contract-agent.js" }
};

const BADGE = "MOCK DATA – POC";
const STATEMENT = "For this proof of concept, business data is simulated in a local JavaScript repository. The agents apply predefined business rules to this data. No live ERP, credit bureau or CLM system is connected.";

// Which data.js exports an agent reads, taken from its own require() line
function dataJsReads(file) {
  const src = fs.readFileSync(path.join(__dirname, file), "utf8");
  const m = src.match(/const\s*\{([^}]+)\}\s*=\s*require\(\s*["']\.\/data\.js["']\s*\)/);
  return m ? m[1].split(",").map(s => s.trim()).filter(Boolean) : [];
}

// The natural-language request the simulator sends (same wording as the console's Deal Desk Checks)
function promptFor(agent, dealId, discount, secured) {
  if (agent === "pricing") return `Can ${dealId} get ${discount}% discount?`;
  if (agent === "credit") return `Credit check for ${dealId}`;
  return `Draft contract for ${dealId} with ${discount}% discount${secured ? " on secured terms" : ""}`;
}

function runExample(agent, prompt) {
  const { text, trace } = AGENTS[agent].module.evaluate(prompt);
  return { prompt, text: maskPan(text), decision: trace.decision };
}

function ruleTable(agent) {
  const p = data.pricingRules;
  return RULES[agent].map(r => ({
    id: r.id, name: r.name, condition: r.condition(p), decision: r.decision(p), meaning: r.meaning(p), implemented: true
  }));
}

function agentInfo(key) {
  const { module: agent, file } = AGENTS[key];
  return {
    key,
    name: agent.name,
    path: agent.path,
    skillId: agent.skills[0].id,
    source: { file: "data.js", reads: dataJsReads(file), type: null, badge: BADGE },
    rules: ruleTable(key),
    notImplemented: NOT_IMPLEMENTED[key].map(n => ({ ...n, status: "Not Implemented" }))
  };
}

function pricingSection() {
  const a = agentInfo("pricing");
  const p = data.pricingRules;
  a.source.type = "Mock JavaScript data";
  a.source.description = "Deal amounts and margins, and the company discount policy.";
  a.policy = [
    { ref: "pricingRules.maxDiscountPct", label: "Standard discount limit (sales rep)", value: `${p.maxDiscountPct}%` },
    { ref: "pricingRules.vpApprovalUpToPct", label: "VP approval limit (policy maximum)", value: `${p.vpApprovalUpToPct}%` }
  ];
  a.records = {
    title: "deals",
    columns: ["Deal ID", "Customer", "Product", "Amount", "Margin"],
    rows: Object.entries(data.deals).map(([id, d]) => [id, d.account, d.product, rupees(d.amount), `${d.marginPct}%`])
  };
  a.calculations = [
    { name: "Discount value", formula: "round(deal amount × discount% ÷ 100)", ref: "rules.js › discountValue()" },
    { name: "Margin after discount", formula: "(margin% − discount%) ÷ (100 − discount%) × 100, to 1 decimal", ref: "rules.js › marginAfterDiscount()", note: "Reported for information only. It does not change the decision." }
  ];
  a.example = runExample("pricing", promptFor("pricing", "ACME-Q4", 20));
  a.production = {
    target: "ERP / SAP Pricing and Policy APIs",
    replaces: ["deals", "pricingRules"],
    mappings: [
      { from: "deals", to: "Deal value and cost from ERP / SAP sales documents" },
      { from: "pricingRules", to: "Discount policy and approval matrix from the pricing policy service" }
    ]
  };
  a.technical = {
    files: ["data.js", "rules.js", "pricing-agent.js"],
    functions: ["pricing-agent.js › evaluate()", "rules.js › decideDiscount()", "rules.js › discountValue()", "rules.js › marginAfterDiscount()", "rules.js › findDealId()", "rules.js › findDiscountPct()"],
    config: a.policy.map(x => `${x.ref} = ${x.value}`)
  };
  return a;
}

function creditSection() {
  const a = agentInfo("credit");
  a.source.type = "Mock customer payment history";
  a.source.description = "Risk score, payment behaviour and credit limit for each customer.";
  a.policy = [
    { ref: 'riskScore === "HIGH"', label: "High-risk classification", value: "HIGH" },
    { ref: "deal.amount > creditLimit", label: "Credit limit test", value: "Deal amount vs limit" }
  ];
  a.records = {
    title: "credit",
    columns: ["Customer", "Risk score", "Late payments (24 m)", "Avg days to pay", "Credit limit", "PAN"],
    // Fields picked one by one. PAN is masked here, before it leaves the server.
    rows: Object.entries(data.credit).map(([name, c]) => [name, c.riskScore, String(c.latePayments24m), `${c.avgDaysToPay} days`, rupees(c.creditLimit), maskPan(c.pan)]),
    note: "PAN is masked on the server (same rule as the Agent Fabric gateway). The full value is never sent to this page."
  };
  a.calculations = [
    { name: "Credit limit check", formula: "deal amount > customer credit limit", ref: "rules.js › assessCredit()" },
    { name: "Recommendation", formula: "secured terms if risk is HIGH or the deal is over the limit; otherwise standard terms", ref: "rules.js › assessCredit()" }
  ];
  a.example = runExample("credit", promptFor("credit", "GLOBEX-Q4"));
  a.production = {
    target: "AR / Credit Management APIs",
    replaces: ["credit"],
    mappings: [
      { from: "credit.riskScore", to: "Risk class from the credit management system or bureau" },
      { from: "credit.latePayments24m, avgDaysToPay", to: "Payment history from Accounts Receivable" },
      { from: "credit.creditLimit", to: "Approved credit limit and open exposure" }
    ]
  };
  a.technical = {
    files: ["data.js", "rules.js", "credit-agent.js"],
    functions: ["credit-agent.js › evaluate()", "rules.js › assessCredit()", "rules.js › findAccount()", "rules.js › findDealId()"],
    config: ['riskScore "HIGH" → secured terms', "deal amount > creditLimit → secured terms"]
  };
  return a;
}

function contractSection() {
  const a = agentInfo("contract");
  const p = data.pricingRules;
  a.source.type = "Mock legal templates";
  a.source.description = "Three contract templates. Selection also uses the pricing policy and the customer's risk score.";
  a.policy = [
    { ref: "pricingRules.maxDiscountPct", label: "Above this, use the extended template", value: `${p.maxDiscountPct}%` },
    { ref: "pricingRules.vpApprovalUpToPct", label: "Above this, refuse to draft", value: `${p.vpApprovalUpToPct}%` },
    { ref: 'credit[customer].riskScore === "HIGH"', label: "Forces the secured template", value: "HIGH" }
  ];
  const selectedBy = { secured: "CTR-RISK or CTR-REQ", extended: "CTR-EXT", standard: "CTR-STD" };
  a.records = {
    title: "contractTerms",
    columns: ["Template", "Terms", "Selected by rule"],
    rows: Object.entries(data.contractTerms).map(([k, terms]) => [k.toUpperCase(), terms, selectedBy[k] || "–"])
  };
  a.calculations = [
    { name: "Final price", formula: "round(deal amount × (100 − discount%) ÷ 100)", ref: "rules.js › finalPrice()" },
    { name: "Draft ID", formula: "CTR-<deal ID>-<discount>", ref: "contract-agent.js › evaluate()" }
  ];
  a.influences = [
    { from: "Pricing policy", used: true, detail: `Uses the same thresholds: refuses above ${p.vpApprovalUpToPct}%, extended template above ${p.maxDiscountPct}%.` },
    { from: "Credit risk score", used: true, detail: "A stored HIGH risk score forces the secured template." },
    { from: "Credit limit comparison", used: false, detail: "Not Implemented: the Contract Agent does not compare the deal with the credit limit." }
  ];
  a.example = runExample("contract", promptFor("contract", "ACME-Q4", 20));
  a.production = {
    target: "CLM / Approved Contract Template APIs",
    replaces: ["contractTerms"],
    mappings: [
      { from: "contractTerms", to: "Approved templates and clause library from the CLM system" },
      { from: "Draft ID", to: "Contract record created in CLM" }
    ]
  };
  a.technical = {
    files: ["data.js", "rules.js", "contract-agent.js"],
    functions: ["contract-agent.js › evaluate()", "rules.js › contractDiscountAllowed()", "rules.js › selectContractTemplate()", "rules.js › finalPrice()"],
    config: a.policy.map(x => `${x.ref} → ${x.value}`)
  };
  return a;
}

function buildDataSources() {
  const agents = [pricingSection(), creditSection(), contractSection()];
  return {
    sourceOfTruth: { badge: BADGE, statement: STATEMENT, file: "data.js", categories: Object.keys(data) },
    architecture: {
      poc: {
        repository: { name: "Mock Data Repository", file: "data.js", categories: Object.keys(data), badge: BADGE },
        agents: agents.map(a => ({ key: a.key, name: a.name, path: a.path, reads: a.source.reads })),
        protocol: { name: "A2A Protocol Layer", status: "live", detail: "JSON-RPC 2.0 · message/send · Agent Cards at /<agent>/.well-known/agent-card.json · A2A 0.3.0", note: "Served by this service." },
        consumers: [
          {
            name: "MuleSoft Agent Fabric",
            status: "integrated",
            detail: "Deal Desk Broker network registers the three agent URLs and masks PANs at the gateway.",
            evidence: { label: "deal-desk-network › agent-network.yaml", url: "https://github.com/deepshikhalmp-dot/deal-desk-network/blob/main/agent-network.yaml" },
            note: "Configured outside this service. Its calls are not visible to this dashboard."
          },
          {
            name: "Salesforce Agentforce",
            status: "integrated",
            detail: "Deal Desk Agent calls the Agent Fabric broker through an Apex callout and saves the decision on the Opportunity.",
            evidence: { label: "deal-desk-salesforce", url: "https://github.com/deepshikhalmp-dot/deal-desk-salesforce" },
            note: "Reaches these agents through the broker, not directly."
          }
        ]
      },
      production: {
        label: "Proposed Architecture",
        note: "Conceptual target state. None of these systems is connected today.",
        mappings: [
          ...agents.map(a => ({ agent: a.name, key: a.key, target: a.production.target, replaces: a.production.replaces })),
          { agent: "Sales Agent (Salesforce)", key: "sales", target: "Salesforce Account / Opportunity", replaces: [], detail: "Customer and deal context comes from the Opportunity instead of deal IDs typed in chat." }
        ]
      }
    },
    agents,
    simulator: {
      deals: Object.entries(data.deals).map(([id, d]) => ({ id, account: d.account })),
      discountAgents: ["pricing", "contract"],
      securedOptionAgents: ["contract"]
    }
  };
}

// ---------- Explain one decision ----------
const DISCOUNT_RE = /^\d{1,3}(\.\d{1,2})?$/;

function explain(query) {
  const one = v => (typeof v === "string" ? v.trim() : undefined);
  const agentKey = one(query.agent);
  const dealId = one(query.deal);
  const discountRaw = one(query.discount);
  const secured = one(query.secured) === "1";

  if (!AGENTS[agentKey]) return { error: "agent must be pricing, credit or contract" };
  if (!dealId || !Object.prototype.hasOwnProperty.call(data.deals, dealId)) {
    return { error: `deal must be one of: ${Object.keys(data.deals).join(", ")}` };
  }
  let discount = null;
  if (agentKey !== "credit") {
    if (!discountRaw || !DISCOUNT_RE.test(discountRaw) || Number(discountRaw) > 100) {
      return { error: "discount must be a number from 0 to 100 (up to 2 decimals)" };
    }
    discount = Number(discountRaw);
  }

  const prompt = promptFor(agentKey, dealId, discount, secured && agentKey === "contract");
  const { module: agent } = AGENTS[agentKey];
  const { text, trace } = agent.evaluate(prompt);
  return {
    agent: agentKey,
    agentName: agent.name,
    endpoint: agent.path,
    prompt,
    text: maskPan(text),
    decision: trace.decision,
    steps: trace.steps,
    dataUsed: trace.dataUsed,
    source: { file: "data.js", badge: BADGE, function: `${AGENTS[agentKey].file} › evaluate()` }
  };
}

module.exports = { buildDataSources, explain, promptFor, dataJsReads };
