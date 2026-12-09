// Pricing Agent – pretends to be the ERP / Finance system
const { deals, pricingRules } = require("./data.js");
const { rupees, findDealId, findDiscountPct, decideDiscount, discountValue, marginAfterDiscount } = require("./rules.js");
const { createTrace } = require("./trace.js");

// Returns the reply text and a trace of the rules applied
function evaluate(question) {
  const text = question.toUpperCase();
  const trace = createTrace("pricing");

  // 1. Find which deal is being asked about
  const dealId = findDealId(text, deals);
  if (!dealId) {
    trace.step("deal", "Identify deal", "No known deal ID in the request", "not-met");
    return trace.finish(`I could not find a deal ID in your request. Known deals: ${Object.keys(deals).join(", ")}.`,
      { code: "NEEDS_INPUT", label: "MORE INFORMATION NEEDED" });
  }
  const deal = deals[dealId];
  trace.step("deal", "Identify deal", `${dealId} (${deal.account})`, "input");
  trace.data(`deals["${dealId}"].amount`, rupees(deal.amount));
  trace.data(`deals["${dealId}"].marginPct`, `${deal.marginPct}%`);

  // 2. Find the discount % asked for
  const discount = findDiscountPct(text);
  if (discount === null) {
    trace.step("discount", "Requested discount", "No discount % in the request, so deal facts are returned", "info");
    trace.data("pricingRules.maxDiscountPct", `${pricingRules.maxDiscountPct}%`);
    return trace.finish(`${dealId} (${deal.account}): amount ${rupees(deal.amount)}, margin ${deal.marginPct}%. Reps can give up to ${pricingRules.maxDiscountPct}% without approval.`,
      { code: "DEAL_INFO", label: "DEAL INFORMATION" });
  }
  trace.step("discount", "Requested discount", `${discount}%`, "input");

  // 3. Calculate impact (margin is for information; it does not change the decision)
  const value = discountValue(deal.amount, discount);
  const newMargin = marginAfterDiscount(deal.marginPct, discount);
  const summary = `${dealId} (${deal.account}): ${discount}% discount = ${rupees(value)} off ${rupees(deal.amount)}. Margin drops from ${deal.marginPct}% to ${newMargin}%.`;
  trace.step("margin", "Margin impact", `${deal.marginPct}% → ${newMargin}% (reported only, does not affect the decision)`, "info");

  // 4. Apply company policy
  const decision = decideDiscount(discount, pricingRules);
  trace.data("pricingRules.maxDiscountPct", `${pricingRules.maxDiscountPct}%`);
  trace.data("pricingRules.vpApprovalUpToPct", `${pricingRules.vpApprovalUpToPct}%`);
  const withinStandard = discount <= pricingRules.maxDiscountPct;
  trace.step("PRC-STD", "Standard policy check", `${discount}% ≤ ${pricingRules.maxDiscountPct}%?`, withinStandard ? "met" : "not-met", "PRC-STD");
  if (withinStandard) {
    trace.step("PRC-VP", "VP approval check", `Not needed`, "not-reached", "PRC-VP");
    return trace.finish(`APPROVED. ${summary} Within the ${pricingRules.maxDiscountPct}% rep limit.`, decision);
  }
  const withinVp = discount <= pricingRules.vpApprovalUpToPct;
  trace.step("PRC-VP", "VP approval check", `${discount}% ≤ ${pricingRules.vpApprovalUpToPct}%?`, withinVp ? "met" : "not-met", "PRC-VP");
  if (withinVp) {
    return trace.finish(`VP APPROVAL REQUIRED. ${summary} Above the ${pricingRules.maxDiscountPct}% rep limit; VP can approve up to ${pricingRules.vpApprovalUpToPct}%.`, decision);
  }
  return trace.finish(`NOT ALLOWED. ${summary} Exceeds the maximum ${pricingRules.vpApprovalUpToPct}% discount policy.`, decision);
}

const handle = question => evaluate(question).text;

module.exports = {
  name: "Pricing Agent",
  description: "Checks a requested discount against margin rules in the ERP and says if it is approved, needs VP approval, or is not allowed.",
  path: "/pricing",
  skills: [{
    id: "discount_check",
    name: "Discount check",
    description: "Is X% discount allowed on deal Y? Returns decision, discount value and margin impact.",
    tags: ["pricing", "discount", "margin", "deal desk"],
    examples: ["Can ACME-Q4 get 20% discount?"]
  }],
  handle,
  evaluate
};
