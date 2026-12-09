// Deal Desk console – protocol + parsing core.
// Pure functions, no DOM. Loaded by the browser (window.DealDeskCore) and by
// the Node test suite (require), so the parsing is tested against real agent output.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DealDeskCore = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MAX_PROMPT_LENGTH = 1000;

  // ---------- IDs ----------
  function uuid() {
    const c = typeof crypto !== "undefined" ? crypto : null;
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
    // randomUUID needs a secure context; getRandomValues works everywhere
    const b = new Uint8Array(16);
    c.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  // ---------- Input ----------
  function validatePrompt(raw) {
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text) return { ok: false, error: "Enter a request for the agent." };
    if (text.length > MAX_PROMPT_LENGTH) {
      return { ok: false, error: `Keep the request under ${MAX_PROMPT_LENGTH} characters (currently ${text.length}).` };
    }
    return { ok: true, text };
  }

  // ---------- A2A 0.3.0 request ----------
  // JSON-RPC 2.0 envelope, method message/send, MessageSendParams with one TextPart.
  // Fresh JSON-RPC id and messageId on every call.
  function buildMessageSendRequest(text) {
    return {
      jsonrpc: "2.0",
      id: uuid(),
      method: "message/send",
      params: {
        message: {
          kind: "message",
          role: "user",
          messageId: uuid(),
          parts: [{ kind: "text", text }]
        }
      }
    };
  }

  // ---------- A2A response ----------
  function partsToText(parts) {
    if (!Array.isArray(parts)) return [];
    return parts.map(p => {
      if (!p || typeof p !== "object") return null;
      if (p.kind === "text" && typeof p.text === "string") return p.text;
      if (p.kind === "data") return JSON.stringify(p.data, null, 2);
      if (p.kind === "file") {
        const f = p.file || {};
        return `[file: ${f.name || f.uri || "attachment"}]`;
      }
      return null;
    }).filter(t => t !== null && t !== "");
  }

  const FAILED_TASK_STATES = ["failed", "rejected", "canceled"];

  // Turns { httpStatus, bodyText, requestId } into a verdict. Never assumes success:
  // the call only counts as successful when the HTTP status is 2xx, the body is
  // JSON-RPC 2.0, the id matches the request, and it carries a result.
  function interpretResponse({ httpStatus, bodyText, requestId }) {
    const out = {
      ok: false,
      outcome: null,
      title: "",
      message: "",
      json: null,
      kind: null,
      texts: [],
      text: "",
      taskState: null,
      error: null,
      checks: { httpOk: httpStatus >= 200 && httpStatus < 300, isJson: false, jsonrpc: false, idMatch: false }
    };

    let json;
    try {
      json = JSON.parse(bodyText);
      out.checks.isJson = true;
      out.json = json;
    } catch (e) {
      if (!out.checks.httpOk) {
        out.outcome = "http-error";
        out.title = `HTTP ${httpStatus}`;
        out.message = httpStatus === 502 || httpStatus === 503 || httpStatus === 504
          ? "The service is unavailable or still starting. Retry in a few seconds."
          : "The endpoint returned an error page instead of a JSON-RPC response.";
      } else {
        out.outcome = "invalid-json";
        out.title = "Invalid JSON response";
        out.message = "The endpoint answered, but the body is not valid JSON.";
      }
      return out;
    }

    if (!json || typeof json !== "object" || Array.isArray(json)) {
      out.outcome = "invalid-envelope";
      out.title = "Unexpected response";
      out.message = "The response is JSON but not a JSON-RPC object.";
      return out;
    }

    out.checks.jsonrpc = json.jsonrpc === "2.0";
    out.checks.idMatch = json.id === requestId;

    if (json.error && typeof json.error === "object") {
      out.outcome = "a2a-error";
      out.kind = "error";
      out.error = { code: json.error.code, message: json.error.message, data: json.error.data };
      out.title = `A2A / JSON-RPC error ${json.error.code ?? ""}`.trim();
      out.message = json.error.message || "The agent returned an error.";
      return out;
    }

    if (!out.checks.httpOk) {
      out.outcome = "http-error";
      out.title = `HTTP ${httpStatus}`;
      out.message = "The endpoint returned a non-success HTTP status.";
      return out;
    }

    if (!out.checks.jsonrpc || !("result" in json)) {
      out.outcome = "invalid-envelope";
      out.title = "Not a JSON-RPC 2.0 result";
      out.message = !out.checks.jsonrpc ? 'Missing "jsonrpc": "2.0".' : 'The response has neither "result" nor "error".';
      return out;
    }

    if (!out.checks.idMatch) {
      out.outcome = "invalid-envelope";
      out.title = "Response ID mismatch";
      out.message = `Expected id ${requestId}, received ${JSON.stringify(json.id)}.`;
      return out;
    }

    const result = json.result || {};
    out.kind = result.kind || (Array.isArray(result.parts) ? "message" : "unknown");

    if (out.kind === "message") {
      out.texts = partsToText(result.parts);
    } else if (out.kind === "task") {
      out.taskState = result.status?.state || null;
      const statusTexts = partsToText(result.status?.message?.parts);
      const artifactTexts = (Array.isArray(result.artifacts) ? result.artifacts : [])
        .flatMap(a => partsToText(a?.parts));
      out.texts = [...artifactTexts, ...statusTexts];
      if (!out.texts.length && Array.isArray(result.history)) {
        const lastAgent = [...result.history].reverse().find(m => m?.role === "agent");
        out.texts = partsToText(lastAgent?.parts);
      }
      if (FAILED_TASK_STATES.includes(out.taskState)) {
        out.outcome = "task-failed";
        out.title = `Task ${out.taskState}`;
        out.message = out.texts.join("\n") || "The agent reported that the task did not complete.";
        out.text = out.texts.join("\n\n");
        return out;
      }
    } else {
      out.outcome = "invalid-envelope";
      out.title = "Unrecognised result";
      out.message = `Result kind "${out.kind}" is not a message or task.`;
      return out;
    }

    out.text = out.texts.join("\n\n");
    out.ok = true;
    out.outcome = "success";
    out.title = out.kind === "task" ? `Task ${out.taskState || "returned"}` : "Message received";
    return out;
  }

  // ---------- Privacy ----------
  // Indian PAN (5 letters, 4 digits, 1 letter). Same mask as the Agent Fabric gateway:
  // AAACA1234F -> AAACA****F
  const PAN_RE = /\b([A-Z]{5})(\d{4})([A-Z])\b/g;
  function maskPan(text) {
    return typeof text === "string" ? text.replace(PAN_RE, "$1****$3") : text;
  }

  // ---------- Business parsers ----------
  // Each parser reads the agent's own reply text and returns only the fields it
  // finds there. Nothing is computed or filled in when a phrase is missing.
  const NUM = "(\\d+(?:\\.\\d+)?)";
  const RUPEES = "(₹[\\d,]+)";

  function field(fields, label, value, tone) {
    if (value !== undefined && value !== null && value !== "") fields.push({ label, value, tone: tone || null });
  }
  function m(text, re) { return text.match(re); }

  function needsInput(text) {
    return /^I (could not find|need)/.test(text) ? { label: "More information needed", tone: "neutral" } : null;
  }

  function parsePricing(text) {
    const fields = [];
    let headline = needsInput(text);
    const decision = m(text, /^(APPROVED|VP APPROVAL REQUIRED|NOT ALLOWED)\./);
    if (decision) {
      const tone = { "APPROVED": "good", "VP APPROVAL REQUIRED": "warn", "NOT ALLOWED": "bad" }[decision[1]];
      headline = { label: decision[1], tone };
    }
    const deal = m(text, /([A-Z0-9]+-[A-Z0-9]+) \(([^)]+)\)/);
    if (deal) { field(fields, "Deal", deal[1]); field(fields, "Customer", deal[2]); }

    const disc = m(text, new RegExp(`${NUM}% discount = ${RUPEES} off ${RUPEES}`));
    if (disc) {
      field(fields, "Requested discount", `${disc[1]}%`);
      field(fields, "Discount value", `${disc[2]} off ${disc[3]}`);
    }
    const margin = m(text, new RegExp(`Margin drops from ${NUM}% to ${NUM}%`));
    if (margin) field(fields, "Margin impact", `${margin[1]}% → ${margin[2]}%`, Number(margin[2]) < 20 ? "warn" : null);

    const info = m(text, new RegExp(`amount ${RUPEES}, margin ${NUM}%`));
    if (info) {
      headline = headline || { label: "Deal information", tone: "neutral" };
      field(fields, "Deal amount", info[1]);
      field(fields, "Current margin", `${info[2]}%`);
    }

    const repLimit = m(text, new RegExp(`(?:Within|Above) the ${NUM}% rep limit|Reps can give up to ${NUM}%`));
    if (repLimit) field(fields, "Rep approval limit", `${repLimit[1] || repLimit[2]}%`);
    const maxAllowed = m(text, new RegExp(`VP can approve up to ${NUM}%|Exceeds the maximum ${NUM}%`));
    if (maxAllowed) field(fields, "Maximum allowed discount", `${maxAllowed[1] || maxAllowed[2]}% (with VP approval)`);

    const clause = m(text, /(Within the [\d.]+% rep limit|Above the [\d.]+% rep limit; VP can approve up to [\d.]+%|Exceeds the maximum [\d.]+% discount policy)/);
    if (clause) field(fields, "Approval requirement", clause[1]);

    return { headline, fields };
  }

  function parseCredit(text) {
    const fields = [];
    let headline = needsInput(text);
    const head = m(text, /^(.+?)\s[–-]\scredit risk (\w+)\./);
    if (head) {
      field(fields, "Customer", head[1]);
      const tone = { LOW: "good", MEDIUM: "warn", HIGH: "bad" }[head[2]] || null;
      field(fields, "Risk level", head[2], tone);
    }
    const hist = m(text, /(\d+) late payments? in last (\d+) months, pays in (\d+) days on average/);
    if (hist) field(fields, "Payment history", `${hist[1]} late payments in ${hist[2]} months · pays in ${hist[3]} days on average`);

    const limit = m(text, new RegExp(`Credit limit ${RUPEES}`));
    if (limit) field(fields, "Credit limit", limit[1]);

    const check = m(text, new RegExp(`Deal amount ${RUPEES} (EXCEEDS the credit limit|is within the credit limit)`));
    if (check) {
      const exceeds = check[2].startsWith("EXCEEDS");
      field(fields, "Credit limit check", `Deal ${check[1]} ${exceeds ? "exceeds the limit" : "is within the limit"}`, exceeds ? "bad" : "good");
    }

    const pan = m(text, /Customer PAN: ([A-Z0-9*]+)/);
    if (pan) field(fields, "PAN (masked in this view)", maskPan(pan[1]));

    const rec = m(text, /RECOMMENDATION:\s*(.+?)\s*$/);
    if (rec) {
      field(fields, "Recommendation", rec[1]);
      const approved = /^Credit approved/i.test(rec[1]);
      headline = { label: approved ? "CREDIT APPROVED" : "SECURED TERMS ADVISED", tone: approved ? "good" : "bad" };
    }
    return { headline, fields };
  }

  function parseContract(text) {
    const fields = [];
    let headline = needsInput(text);

    const refused = m(text, new RegExp(`^CANNOT DRAFT\\. ([A-Z0-9]+-[A-Z0-9]+): ${NUM}% discount exceeds the ${NUM}% policy maximum`));
    if (refused) {
      headline = { label: "CANNOT DRAFT", tone: "bad" };
      field(fields, "Deal", refused[1]);
      field(fields, "Requested discount", `${refused[2]}%`, "bad");
      field(fields, "Policy maximum", `${refused[3]}%`);
      return { headline, fields };
    }

    const draft = m(text, /CONTRACT DRAFT (CTR-\S+) for ([A-Z0-9]+-[A-Z0-9]+) \(([^)]+)\)/);
    if (draft) {
      headline = { label: "DRAFT READY", tone: "good" };
      field(fields, "Draft ID", draft[1]);
      field(fields, "Deal", draft[2]);
      field(fields, "Customer", draft[3]);
    }
    const tpl = m(text, /Template: (\w+)/);
    if (tpl) field(fields, "Contract template", tpl[1], tpl[1] === "SECURED" ? "warn" : null);

    const price = m(text, new RegExp(`Price: ${RUPEES} less ${NUM}% = ${RUPEES}`));
    if (price) {
      field(fields, "List price", price[1]);
      field(fields, "Discount", `${price[2]}%`);
      field(fields, "Final price", price[3]);
    }
    const terms = m(text, /Terms: (.+?)\. Reason:/);
    if (terms) field(fields, "Suggested terms", terms[1]);
    const reason = m(text, /Reason: (.+?)\.?\s*$/);
    if (reason) field(fields, "Template reason", reason[1]);

    return { headline, fields };
  }

  const PARSERS = { "/pricing": parsePricing, "/credit": parseCredit, "/contract": parseContract };

  function parseBusiness(agentPath, text) {
    const parser = PARSERS[agentPath];
    if (!parser || typeof text !== "string" || !text) return { headline: null, fields: [] };
    return parser(text.trim());
  }

  // ---------- Misc ----------
  function curlFor(url, body) {
    const json = JSON.stringify(body).replace(/'/g, "'\\''");
    return `curl -s '${url.replace(/'/g, "'\\''")}' \\\n  -H 'Content-Type: application/json' \\\n  -d '${json}'`;
  }

  return {
    MAX_PROMPT_LENGTH,
    uuid,
    validatePrompt,
    buildMessageSendRequest,
    interpretResponse,
    partsToText,
    maskPan,
    parseBusiness,
    parsePricing,
    parseCredit,
    parseContract,
    curlFor
  };
});
