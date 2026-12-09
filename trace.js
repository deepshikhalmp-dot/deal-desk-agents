// Decision trace – lets an agent record, while it decides, which steps it took.
// The dashboard shows this trace in "How Does the Agent Decide?".
// Step status: "input" (data looked up), "met" / "not-met" (a rule's condition),
// "not-reached" (a later rule that was never checked), "info" (reported only).
// Never put sensitive values (such as PAN) in a trace.
function createTrace(agent) {
  const trace = { agent, steps: [], dataUsed: [], decision: null };
  return {
    step(id, label, detail, status, ruleId) {
      trace.steps.push({ id, label, detail, status, ruleId: ruleId || null });
    },
    data(ref, value) {
      trace.dataUsed.push({ ref, value });
    },
    // Ends the evaluation: returns the reply text and the finished trace
    finish(text, decision) {
      trace.decision = { code: decision.code, label: decision.label, ruleId: decision.ruleId || null };
      return { text, trace };
    }
  };
}

module.exports = { createTrace };
