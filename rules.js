// Business rules – one place for the decision logic of all 3 agents.
//
// The numbers (thresholds, limits, templates) live in data.js.
// The logic that uses them lives here, once. The agents call these functions
// to decide, and the dashboard's "Data Sources & Business Rules" tab reads the
// rule descriptions below, so what the page shows is what the agents run.
// Every rule has an id (PRC-…, CRD-…, CTR-…) so a decision can name the rule that fired.

// ---------- Reading the request ----------
const rupees = n => "₹" + n.toLocaleString("en-IN");

// First known deal ID that appears in the (upper-cased) request text
function findDealId(text, deals) {
  return Object.keys(deals).find(id => text.includes(id));
}

// First "<number>%" in the request, or null
function findDiscountPct(text) {
  const match = text.match(/(\d+(\.\d+)?)\s*%/);
  return match ? parseFloat(match[1]) : null;
}

// First known customer name that appears in the (upper-cased) request text
function findAccount(text, credit) {
  return Object.keys(credit).find(name => text.includes(name.toUpperCase()));
}

// ---------- Pricing (ERP / Finance) ----------
const PRICING = {
  APPROVED: { code: "APPROVED", label: "APPROVED", ruleId: "PRC-STD" },
  VP_APPROVAL_REQUIRED: { code: "VP_APPROVAL_REQUIRED", label: "VP APPROVAL REQUIRED", ruleId: "PRC-VP" },
  NOT_ALLOWED: { code: "NOT_ALLOWED", label: "NOT ALLOWED", ruleId: "PRC-MAX" }
};

function decideDiscount(discountPct, policy) {
  if (discountPct <= policy.maxDiscountPct) return PRICING.APPROVED;
  if (discountPct <= policy.vpApprovalUpToPct) return PRICING.VP_APPROVAL_REQUIRED;
  return PRICING.NOT_ALLOWED;
}

function discountValue(amount, discountPct) {
  return Math.round(amount * discountPct / 100);
}

// Margin on the discounted price, as a string with 1 decimal (for information only)
function marginAfterDiscount(marginPct, discountPct) {
  return ((marginPct - discountPct) / (100 - discountPct) * 100).toFixed(1);
}

// ---------- Credit (credit bureau / AR) ----------
const CREDIT = {
  SECURED: { code: "SECURED_TERMS", label: "SECURED TERMS ADVISED" },
  APPROVED: { code: "CREDIT_APPROVED", label: "CREDIT APPROVED", ruleId: "CRD-OK" }
};

// record: one entry of data.credit. dealAmount: the deal being checked, or null if none.
function assessCredit(record, dealAmount) {
  const highRisk = record.riskScore === "HIGH";
  const overLimit = dealAmount !== null && dealAmount > record.creditLimit;
  const decision = highRisk || overLimit
    ? { ...CREDIT.SECURED, ruleId: highRisk ? "CRD-RISK" : "CRD-LIMIT" }
    : CREDIT.APPROVED;
  return { highRisk, overLimit, decision };
}

// ---------- Contract (Legal / CLM) ----------
const SECURED_REQUEST = /SECURED|ADVANCE|HIGH RISK/;   // words that ask for secured terms

function contractDiscountAllowed(discountPct, policy) {
  return discountPct <= policy.vpApprovalUpToPct;
}

// Checked in this order; the first match wins.
function selectContractTemplate({ highRiskRecord, securedRequested, discountPct }, policy) {
  if (highRiskRecord) return { template: "secured", reason: "customer is flagged high credit risk", ruleId: "CTR-RISK" };
  if (securedRequested) return { template: "secured", reason: "secured terms were requested", ruleId: "CTR-REQ" };
  if (discountPct > policy.maxDiscountPct) {
    return { template: "extended", reason: `discount above ${policy.maxDiscountPct}% is offset by a longer commitment`, ruleId: "CTR-EXT" };
  }
  return { template: "standard", reason: "discount within standard limits", ruleId: "CTR-STD" };
}

function finalPrice(amount, discountPct) {
  return Math.round(amount * (100 - discountPct) / 100);
}

// ---------- Rule catalogue (read by the dashboard) ----------
// `condition` and `decision` take the live policy from data.js, so the text
// always shows the thresholds the agents are using.
const RULES = {
  pricing: [
    { id: "PRC-STD", name: "Standard policy check", condition: p => `Discount ≤ ${p.maxDiscountPct}%`, decision: () => "APPROVED", meaning: () => "Within the sales rep's own limit" },
    { id: "PRC-VP", name: "VP approval check", condition: p => `Discount above ${p.maxDiscountPct}% and ≤ ${p.vpApprovalUpToPct}%`, decision: () => "VP APPROVAL REQUIRED", meaning: p => `A VP can approve up to ${p.vpApprovalUpToPct}%` },
    { id: "PRC-MAX", name: "Policy maximum", condition: p => `Discount above ${p.vpApprovalUpToPct}%`, decision: () => "NOT ALLOWED", meaning: () => "Rejected. There is no further escalation path" }
  ],
  credit: [
    { id: "CRD-RISK", name: "Risk classification", condition: () => "Stored risk score is HIGH", decision: () => "SECURED TERMS ADVISED", meaning: () => "Do not extend credit; use secured terms (advance payment)" },
    { id: "CRD-LIMIT", name: "Credit limit comparison", condition: () => "Deal amount is above the customer's credit limit", decision: () => "SECURED TERMS ADVISED", meaning: () => "Do not extend credit; use secured terms (advance payment)" },
    { id: "CRD-OK", name: "Standard terms", condition: () => "Risk is not HIGH and the deal is within the credit limit", decision: () => "CREDIT APPROVED", meaning: () => "Standard payment terms are fine" }
  ],
  contract: [
    { id: "CTR-CAP", name: "Policy maximum", condition: p => `Discount above ${p.vpApprovalUpToPct}%`, decision: () => "CANNOT DRAFT", meaning: () => "Legal will not draft above the pricing policy maximum" },
    { id: "CTR-RISK", name: "Credit risk flag", condition: () => "Customer's stored risk score is HIGH", decision: () => "SECURED template", meaning: () => "Checked first; overrides everything below" },
    { id: "CTR-REQ", name: "Secured terms requested", condition: () => 'Request mentions "secured", "advance" or "high risk"', decision: () => "SECURED template", meaning: () => "The caller asked for secured terms" },
    { id: "CTR-EXT", name: "Discount above standard", condition: p => `Discount above ${p.maxDiscountPct}%`, decision: () => "EXTENDED template", meaning: () => "A longer commitment offsets the larger discount" },
    { id: "CTR-STD", name: "Standard terms", condition: () => "None of the above", decision: () => "STANDARD template", meaning: () => "Discount within standard limits" }
  ]
};

// Things a reader might expect but the code does not do. Shown as "Not Implemented".
const NOT_IMPLEMENTED = {
  pricing: [
    { name: "Margin-based approval", detail: "Margin after discount is calculated and reported, but it never changes the decision." },
    { name: "Escalation above the policy maximum", detail: "Above the VP limit the answer is NOT ALLOWED; there is no CFO or exception path." },
    { name: "Per-deal or per-customer limits", detail: "The same thresholds apply to every deal." }
  ],
  credit: [
    { name: "Risk scoring from payment history", detail: "The risk score is read from the stored record. Late payments and days-to-pay are reported but not used to calculate it." },
    { name: "Outstanding balance / current exposure", detail: "Only the deal amount is compared with the credit limit; existing receivables are not considered." },
    { name: "Advance payment percentage", detail: "The Credit Agent recommends secured terms (advance payment). The 50% figure comes from the Contract Agent's secured template." }
  ],
  contract: [
    { name: "Credit limit check", detail: "Template selection uses the stored risk score only, not the credit limit comparison the Credit Agent makes." },
    { name: "VP approval verification", detail: "Discounts between the standard and VP limits are drafted without checking that a VP approved them." },
    { name: "Document generation", detail: "The draft ID and terms are returned as text; no contract document is created." }
  ]
};

module.exports = {
  rupees,
  findDealId,
  findDiscountPct,
  findAccount,
  PRICING,
  decideDiscount,
  discountValue,
  marginAfterDiscount,
  CREDIT,
  assessCredit,
  SECURED_REQUEST,
  contractDiscountAllowed,
  selectContractTemplate,
  finalPrice,
  RULES,
  NOT_IMPLEMENTED
};
