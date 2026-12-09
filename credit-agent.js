// Credit Agent – pretends to be the credit bureau / Accounts Receivable system
const { credit, deals } = require("./data.js");
const { rupees, findDealId, findAccount, assessCredit } = require("./rules.js");
const { createTrace } = require("./trace.js");

// Returns the reply text and a trace of the rules applied (the trace never holds the PAN)
function evaluate(question) {
  const text = question.toUpperCase();
  const trace = createTrace("credit");

  // 1. Find the customer: by name, or via a deal ID
  const dealId = findDealId(text, deals);
  let account = findAccount(text, credit);
  const foundBy = account ? "customer name" : "deal ID";
  if (!account && dealId) account = deals[dealId].account;
  if (!account) {
    trace.step("customer", "Identify customer", "No known customer name or deal ID in the request", "not-met");
    return trace.finish(`I could not find a customer in your request. Known customers: ${Object.keys(credit).join(", ")}.`,
      { code: "NEEDS_INPUT", label: "MORE INFORMATION NEEDED" });
  }
  const c = credit[account];
  trace.step("customer", "Identify customer", `${account} (found by ${foundBy})`, "input");
  trace.data(`credit["${account}"].riskScore`, c.riskScore);
  trace.data(`credit["${account}"].latePayments24m`, String(c.latePayments24m));
  trace.data(`credit["${account}"].avgDaysToPay`, `${c.avgDaysToPay} days`);
  trace.data(`credit["${account}"].creditLimit`, rupees(c.creditLimit));

  // 2. Payment history summary (PAN included on purpose – Governance will mask it)
  let answer = `${account} – credit risk ${c.riskScore}. ${c.latePayments24m} late payments in last 24 months, pays in ${c.avgDaysToPay} days on average. Credit limit ${rupees(c.creditLimit)}. Customer PAN: ${c.pan}.`;
  trace.step("history", "Payment history", `${c.latePayments24m} late payments in 24 months, pays in ${c.avgDaysToPay} days (reported only)`, "info");
  trace.step("pan", "Customer PAN", "Added to the reply on purpose; the Agent Fabric gateway masks it", "info");

  // 3. Compare deal amount with credit limit
  const deal = dealId ? deals[dealId] : Object.values(deals).find(d => d.account === account);
  const { highRisk, overLimit, decision } = assessCredit(c, deal ? deal.amount : null);
  trace.step("CRD-RISK", "Risk classification", `Stored risk score ${c.riskScore}. Is it HIGH?`, highRisk ? "met" : "not-met", "CRD-RISK");
  if (deal) {
    const dealRef = dealId || Object.keys(deals).find(id => deals[id] === deal);
    trace.data(`deals["${dealRef}"].amount`, rupees(deal.amount));
    trace.step("CRD-LIMIT", "Credit limit comparison", `Deal ${rupees(deal.amount)} > limit ${rupees(c.creditLimit)}?`, overLimit ? "met" : "not-met", "CRD-LIMIT");
    answer += overLimit
      ? ` Deal amount ${rupees(deal.amount)} EXCEEDS the credit limit.`
      : ` Deal amount ${rupees(deal.amount)} is within the credit limit.`;
  } else {
    trace.step("CRD-LIMIT", "Credit limit comparison", "No deal found for this customer", "not-reached", "CRD-LIMIT");
  }

  // 4. Recommendation
  if (highRisk || overLimit) {
    answer += " RECOMMENDATION: Do not extend credit – use secured terms (advance payment).";
  } else {
    answer += " RECOMMENDATION: Credit approved – standard payment terms are fine.";
  }
  return trace.finish(answer, decision);
}

const handle = question => evaluate(question).text;

module.exports = {
  name: "Credit Agent",
  description: "Checks a customer's payment history, credit risk and credit limit from the credit bureau / AR system and recommends payment terms.",
  path: "/credit",
  skills: [{
    id: "credit_check",
    name: "Customer credit check",
    description: "Is customer X (or the customer on deal Y) creditworthy? Returns risk score, payment history, limit check and recommendation.",
    tags: ["credit", "risk", "payment history", "deal desk"],
    examples: ["Check credit for Acme Retail", "Credit check for GLOBEX-Q4"]
  }],
  handle,
  evaluate
};
