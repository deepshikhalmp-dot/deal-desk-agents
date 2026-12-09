// Contract Agent – pretends to be the Legal / Contract Lifecycle Management (CLM) system
const { deals, credit, pricingRules, contractTerms } = require("./data.js");
const { rupees, findDealId, findDiscountPct, SECURED_REQUEST, contractDiscountAllowed, selectContractTemplate, finalPrice } = require("./rules.js");
const { createTrace } = require("./trace.js");

// Returns the reply text and a trace of the rules applied
function evaluate(question) {
  const text = question.toUpperCase();
  const trace = createTrace("contract");

  // 1. Find the deal
  const dealId = findDealId(text, deals);
  if (!dealId) {
    trace.step("deal", "Identify deal", "No known deal ID in the request", "not-met");
    return trace.finish(`I need a deal ID to draft a contract. Known deals: ${Object.keys(deals).join(", ")}.`,
      { code: "NEEDS_INPUT", label: "MORE INFORMATION NEEDED" });
  }
  const deal = deals[dealId];
  trace.step("deal", "Identify deal", `${dealId} (${deal.account})`, "input");
  trace.data(`deals["${dealId}"].amount`, rupees(deal.amount));

  // 2. Discount (0% if not mentioned) – legal will not draft above policy maximum
  const asked = findDiscountPct(text);
  const discount = asked === null ? 0 : asked;
  trace.step("discount", "Requested discount", asked === null ? "None given, so 0%" : `${discount}%`, "input");
  trace.data("pricingRules.vpApprovalUpToPct", `${pricingRules.vpApprovalUpToPct}%`);
  const allowed = contractDiscountAllowed(discount, pricingRules);
  trace.step("CTR-CAP", "Policy maximum", `${discount}% above ${pricingRules.vpApprovalUpToPct}%?`, allowed ? "not-met" : "met", "CTR-CAP");
  if (!allowed) {
    ["CTR-RISK", "CTR-REQ", "CTR-EXT", "CTR-STD"].forEach(id => trace.step(id, TEMPLATE_STEP[id], "Not checked: drafting refused", "not-reached", id));
    return trace.finish(`CANNOT DRAFT. ${dealId}: ${discount}% discount exceeds the ${pricingRules.vpApprovalUpToPct}% policy maximum. Please revise the discount.`,
      { code: "CANNOT_DRAFT", label: "CANNOT DRAFT", ruleId: "CTR-CAP" });
  }

  // 3. Pick the contract template
  const riskyByRequest = SECURED_REQUEST.test(text);                       // caller asked for secured terms
  const riskyByRecord = credit[deal.account]?.riskScore === "HIGH";        // CLM's own counterparty risk flag
  const { template, reason, ruleId } = selectContractTemplate(
    { highRiskRecord: riskyByRecord, securedRequested: riskyByRequest, discountPct: discount }, pricingRules);
  trace.data(`credit["${deal.account}"].riskScore`, credit[deal.account]?.riskScore ?? "no record");
  trace.data("pricingRules.maxDiscountPct", `${pricingRules.maxDiscountPct}%`);
  const checks = [
    ["CTR-RISK", `Stored risk score ${credit[deal.account]?.riskScore ?? "(none)"}. Is it HIGH?`, riskyByRecord],
    ["CTR-REQ", 'Request mentions "secured", "advance" or "high risk"?', riskyByRequest],
    ["CTR-EXT", `${discount}% above ${pricingRules.maxDiscountPct}%?`, discount > pricingRules.maxDiscountPct],
    ["CTR-STD", "No earlier rule matched", true]
  ];
  let decided = false;
  for (const [id, detail, isMet] of checks) {
    if (decided) trace.step(id, TEMPLATE_STEP[id], "Not checked: an earlier rule chose the template", "not-reached", id);
    else trace.step(id, TEMPLATE_STEP[id], detail, isMet ? "met" : "not-met", id);
    if (id === ruleId) decided = true;
  }
  trace.data(`contractTerms.${template}`, contractTerms[template]);

  // 4. Build the draft
  const price = finalPrice(deal.amount, discount);
  const draftId = `CTR-${dealId}-${discount}`;
  trace.step("price", "Final price", `${rupees(deal.amount)} less ${discount}% = ${rupees(price)}`, "info");
  return trace.finish(`CONTRACT DRAFT ${draftId} for ${dealId} (${deal.account}). Template: ${template.toUpperCase()}. Price: ${rupees(deal.amount)} less ${discount}% = ${rupees(price)}. Terms: ${contractTerms[template]}. Reason: ${reason}.`,
    { code: `TEMPLATE_${template.toUpperCase()}`, label: `${template.toUpperCase()} TEMPLATE`, ruleId });
}

const TEMPLATE_STEP = {
  "CTR-RISK": "Credit risk flag",
  "CTR-REQ": "Secured terms requested",
  "CTR-EXT": "Discount above standard",
  "CTR-STD": "Standard terms"
};

const handle = question => evaluate(question).text;

module.exports = {
  name: "Contract Agent",
  description: "Drafts contract terms for a deal from the Legal / CLM system, choosing standard, extended (3-year) or secured (advance payment) templates.",
  path: "/contract",
  skills: [{
    id: "contract_draft",
    name: "Draft contract terms",
    description: "Draft a contract for deal Y with X% discount. Returns draft ID, template, final price, terms and reason.",
    tags: ["contract", "legal", "terms", "deal desk"],
    examples: ["Draft contract for ACME-Q4 with 20% discount"]
  }],
  handle,
  evaluate
};
