// Deal Desk – A2A Agent Testing Console (browser app)
// Every number and response on the page comes from a real call to this service.
// External text is only ever inserted with textContent (never innerHTML).
(() => {
  "use strict";

  const Core = window.DealDeskCore;

  const TIMEOUT_MS = 120000;          // Render free tier can take ~50 s+ to wake
  const WAKE_NOTICE_MS = 5000;        // after this, explain the wait instead of looking stuck
  const RECHECK_MS = 5 * 60 * 1000;   // background status re-check while the tab is visible
  const HISTORY_LIMIT = 100;
  const WAKE_MESSAGE = "Agent service is waking up. Please wait for the live response.";

  // Presentation details per known agent path. Names, skills, versions and
  // protocol come from the live Agent Card, not from here.
  const AGENT_UI = {
    "/pricing": { icon: "calculator", fallbackName: "Pricing Agent", blurb: "Evaluates pricing policies, profit margins and discount approval requirements." },
    "/credit": { icon: "shield", fallbackName: "Credit Agent", blurb: "Checks customer payment history, outstanding credit and risk." },
    "/contract": { icon: "document", fallbackName: "Contract Agent", blurb: "Prepares recommended contract terms using mock legal templates." }
  };

  const SCENARIOS = [
    { path: "/pricing", tag: "A", text: "Can ACME-Q4 get 20% discount?" },
    { path: "/pricing", tag: "B", text: "Can ACME-Q4 get 10% discount?" },
    { path: "/credit", tag: "A", text: "Check credit for Acme Retail" },
    { path: "/credit", tag: "B", text: "Credit check for GLOBEX-Q4" },
    { path: "/contract", tag: "A", text: "Draft contract for ACME-Q4 with 20% discount" },
    { path: "/contract", tag: "B", text: "Draft contract for ACME-Q4 with 15% discount" }
  ];

  const state = {
    agents: [],          // { path, cardPath, name, ui, card, status, detail, cardMs, probeOk }
    registrySource: null,
    info: null,
    history: [],
    current: null,
    activeTab: "business",
    running: false,
    checksRunning: false,
    checking: false,
    seq: 0,
    lastChecked: null
  };

  // ---------------------------------------------------------------- helpers
  const $ = id => document.getElementById(id);

  // Safe element builder: strings become text nodes, never HTML.
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") el.className = v;
        else if (k === "text") el.textContent = v;
        else if (k === "dataset") Object.assign(el.dataset, v);
        else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
        else if (k === "style") continue; // CSP: no inline styles
        else el.setAttribute(k, v === true ? "" : String(v));
      }
    }
    append(el, children);
    return el;
  }
  function append(el, children) {
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    }
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICONS = {
    logo: [["path", { d: "M12 2l8.66 5v10L12 22l-8.66-5V7z" }], ["circle", { cx: 12, cy: 12, r: 3 }], ["path", { d: "M12 2v7M12 15v7M3.34 7l6.06 3.5M14.6 13.5l6.06 3.5M20.66 7l-6.06 3.5M9.4 13.5L3.34 17" }]],
    calculator: [["rect", { x: 4, y: 2, width: 16, height: 20, rx: 2.5 }], ["rect", { x: 7, y: 5, width: 10, height: 4, rx: 1 }], ["path", { d: "M8 13h.01M12 13h.01M16 13h.01M8 17h.01M12 17h.01M16 17h.01", "stroke-width": 2.6 }]],
    shield: [["path", { d: "M12 3l7.5 3v5.5c0 4.6-3.2 8.4-7.5 9.9-4.3-1.5-7.5-5.3-7.5-9.9V6z" }], ["path", { d: "M8.8 12.2l2.2 2.2 4.4-4.6" }]],
    document: [["path", { d: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" }], ["path", { d: "M14 3v5h5M9 13h6M9 17h4" }]],
    agent: [["rect", { x: 4, y: 7, width: 16, height: 12, rx: 3 }], ["path", { d: "M12 3v4M9 12h.01M15 12h.01M9.5 15.5h5" }]],
    play: [["path", { d: "M8 5.5v13l10.5-6.5z", fill: "currentColor" }]],
    refresh: [["path", { d: "M20 12a8 8 0 1 1-2.34-5.66" }], ["path", { d: "M20 4v5h-5" }]],
    close: [["path", { d: "M6 6l12 12M18 6L6 18" }]],
    copy: [["rect", { x: 9, y: 9, width: 11, height: 11, rx: 2 }], ["path", { d: "M5 15V6a2 2 0 0 1 2-2h9" }]],
    bolt: [["path", { d: "M13 2L4.5 13.5H11L10 22l8.5-11.5H12z" }]],
    card: [["rect", { x: 3, y: 5, width: 18, height: 14, rx: 2 }], ["path", { d: "M7 10h6M7 14h4M16 10h1.5M16 14h1.5" }]],
    check: [["path", { d: "M5 12.5l4.5 4.5L19 7.5" }]],
    alert: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M12 7.5v5.5M12 16.5h.01" }]],
    clock: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M12 7v5l3.5 2" }]],
    database: [["ellipse", { cx: 12, cy: 5.5, rx: 7.5, ry: 2.8 }], ["path", { d: "M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8" }]],
    protocol: [["path", { d: "M4 8h13l-3-3M20 16H7l3 3" }]],
    cloud: [["path", { d: "M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.1 4.75 4.75 0 0 0 7 18.5z" }]],
    external: [["path", { d: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" }]],
    arrowDown: [["path", { d: "M12 4v15M6 13l6 6 6-6" }]],
    arrowRight: [["path", { d: "M4 12h15M13 6l6 6-6 6" }]],
    layers: [["path", { d: "M12 3l9 5-9 5-9-5z" }], ["path", { d: "M3 13l9 5 9-5" }]]
  };
  function icon(name, cls) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", `icon ${cls || ""}`.trim());
    for (const [tag, attrs] of ICONS[name] || ICONS.agent) {
      const el = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
      svg.appendChild(el);
    }
    return svg;
  }
  function hydrateIcons(root) {
    root.querySelectorAll("[data-icon]").forEach(el => {
      if (!el.firstChild) el.appendChild(icon(el.dataset.icon));
    });
  }

  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const fmtTime = d => timeFmt.format(d);
  const fmtMs = ms => (ms === null || ms === undefined) ? "–" : ms >= 10000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
  const shortId = id => (typeof id === "string" && id.length > 13) ? `${id.slice(0, 8)}…` : String(id ?? "–");

  async function copyText(text, btn) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const ta = h("textarea", { class: "sr-only", "aria-hidden": "true" });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand("copy"); } catch { ok = false; }
      ta.remove();
    }
    if (btn) {
      const label = btn.querySelector(".btn-text");
      const prev = label ? label.textContent : null;
      btn.classList.add(ok ? "copied" : "copy-failed");
      if (label) label.textContent = ok ? "Copied" : "Copy failed";
      setTimeout(() => {
        btn.classList.remove("copied", "copy-failed");
        if (label) label.textContent = prev;
      }, 1500);
    }
  }
  function copyButton(getText, label) {
    const btn = h("button", { class: "btn btn-ghost btn-sm", type: "button" }, icon("copy"), h("span", { class: "btn-text", text: label || "Copy" }));
    btn.addEventListener("click", () => copyText(getText(), btn));
    return btn;
  }

  // Safe JSON syntax highlighting: tokenises the pretty-printed string and
  // builds spans; values are text nodes.
  function jsonBlock(value, rawText) {
    const pre = h("pre", { class: "code" });
    let pretty;
    if (value !== undefined) pretty = JSON.stringify(value, null, 2);
    else {
      try { pretty = JSON.stringify(JSON.parse(rawText), null, 2); } catch { pretty = null; }
    }
    if (pretty === null || pretty === undefined) {
      pre.textContent = rawText || "(empty body)";
      return pre;
    }
    const re = /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
    let last = 0, mt;
    while ((mt = re.exec(pretty))) {
      if (mt.index > last) pre.appendChild(document.createTextNode(pretty.slice(last, mt.index)));
      const tok = mt[0];
      let cls = "j-num";
      if (tok.startsWith('"')) cls = mt[2] ? "j-key" : "j-str";
      else if (tok === "true" || tok === "false") cls = "j-bool";
      else if (tok === "null") cls = "j-null";
      pre.appendChild(h("span", { class: cls, text: tok }));
      last = re.lastIndex;
    }
    if (last < pretty.length) pre.appendChild(document.createTextNode(pretty.slice(last)));
    return pre;
  }

  function statusPill(stateName, label) {
    return h("span", { class: "status-pill", dataset: { state: stateName } }, h("span", { class: "dot", "aria-hidden": "true" }), h("span", { class: "label", text: label }));
  }
  function setPill(el, stateName, label) {
    el.dataset.state = stateName;
    el.querySelector(".label").textContent = label;
  }
  function outcomePill(rec) {
    if (rec.ok) return h("span", { class: "result-pill", dataset: { tone: "good" } }, icon("check"), "Success");
    return h("span", { class: "result-pill", dataset: { tone: "bad" } }, icon("alert"), outcomeLabel(rec.outcome));
  }
  function outcomeLabel(outcome) {
    return {
      "a2a-error": "A2A error",
      "http-error": "HTTP error",
      "invalid-json": "Invalid JSON",
      "invalid-envelope": "Protocol error",
      "task-failed": "Task failed",
      "network-error": "Network error",
      "timeout": "Timed out"
    }[outcome] || "Failed";
  }

  // ---------------------------------------------------------------- network
  async function timedFetch(url, options) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const t0 = performance.now();
    try {
      const res = await fetch(url, { ...options, signal: ctrl.signal, cache: "no-store", credentials: "same-origin" });
      const text = await res.text();
      return { ok: true, status: res.status, text, ms: performance.now() - t0 };
    } catch (err) {
      const timedOut = err && err.name === "AbortError";
      return { ok: false, status: null, text: "", ms: performance.now() - t0, error: timedOut ? "timeout" : "network", errorMessage: err && err.message };
    } finally {
      clearTimeout(timer);
    }
  }

  // Only same-origin paths of the form /name are accepted from the registry.
  function toLocalPath(urlish) {
    try {
      const u = new URL(urlish, location.origin);
      return u.pathname;
    } catch { return null; }
  }

  // ---------------------------------------------------------------- discovery + status
  async function loadInfo() {
    const r = await timedFetch("/dashboard/api/info", { headers: { Accept: "application/json" } });
    let info = null;
    if (r.ok && r.status === 200) { try { info = JSON.parse(r.text); } catch { info = null; } }
    state.info = info;
    $("meta-env").textContent = info ? info.environment : "Unavailable";
    $("meta-runtime").textContent = info ? info.runtime : "Unavailable";
    if (info && (info.gitCommit || info.gitBranch)) {
      $("footer-build").textContent = `Build ${[info.gitBranch, info.gitCommit].filter(Boolean).join(" @ ")}`;
    }
  }

  async function discoverAgents() {
    const r = await timedFetch("/", { headers: { Accept: "application/json" } });
    let list = null;
    if (r.ok && r.status === 200) {
      try {
        const body = JSON.parse(r.text);
        if (Array.isArray(body.agents)) {
          list = body.agents.map(a => ({
            name: typeof a.name === "string" ? a.name : null,
            path: toLocalPath(a.endpoint),
            cardPath: toLocalPath(a.agentCard)
          })).filter(a => a.path && /^\/[a-z0-9-]+$/i.test(a.path) && a.cardPath === `${a.path}/.well-known/agent-card.json`);
        }
      } catch { list = null; }
    }
    if (list && list.length) {
      state.registrySource = "registry";
    } else {
      state.registrySource = "configured";
      list = Object.keys(AGENT_UI).map(p => ({ name: null, path: p, cardPath: `${p}/.well-known/agent-card.json` }));
      showNotice("The service registry (GET /) did not answer, so the dashboard is using the three configured agent paths.", "warn");
    }
    state.agents = list.map(a => ({
      ...a,
      ui: AGENT_UI[a.path] || { icon: "agent", fallbackName: a.name || a.path, blurb: null },
      card: null,
      status: "checking",
      detail: "Checking…",
      cardMs: null,
      probeOk: null
    }));
    $("kpi-agents").textContent = String(state.agents.length);
    $("kpi-agents-sub").textContent = state.registrySource === "registry" ? "discovered via GET /" : "configured paths";
  }

  async function checkAgent(agent) {
    agent.status = "checking";
    agent.detail = "Fetching Agent Card…";
    renderAgentCard(agent);
    const wakeTimer = setTimeout(() => {
      if (agent.status === "checking") {
        agent.status = "waking";
        agent.detail = "Service waking up…";
        renderAgentCard(agent);
        updateOverall();
      }
    }, WAKE_NOTICE_MS);

    try {
      // 1. Agent Card
      const cr = await timedFetch(agent.cardPath, { headers: { Accept: "application/json" } });
      agent.cardMs = cr.ms;
      if (!cr.ok) {
        agent.status = "offline";
        agent.detail = cr.error === "timeout" ? "Agent Card request timed out" : "Agent Card unreachable";
        return;
      }
      let card = null;
      try { card = JSON.parse(cr.text); } catch { card = null; }
      if (cr.status !== 200 || !card || typeof card.name !== "string" || !card.protocolVersion || !Array.isArray(card.skills)) {
        agent.status = "offline";
        agent.detail = cr.status !== 200 ? `Agent Card HTTP ${cr.status}` : "Agent Card is not valid";
        return;
      }
      agent.card = card;

      // 2. JSON-RPC endpoint probe: an unsupported method must come back as a
      // JSON-RPC error with our id. Proves the POST endpoint is live without
      // running any business logic.
      const probeId = `probe-${Core.uuid()}`;
      const pr = await timedFetch(agent.path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: probeId, method: "dashboard/ping" })
      });
      let pj = null;
      if (pr.ok) { try { pj = JSON.parse(pr.text); } catch { pj = null; } }
      agent.probeOk = !!(pj && pj.jsonrpc === "2.0" && pj.id === probeId && (pj.error || pj.result));
      if (agent.probeOk) {
        agent.status = "online";
        agent.detail = "Card and JSON-RPC endpoint responding";
      } else {
        agent.status = "degraded";
        agent.detail = "Card loads but JSON-RPC endpoint did not answer correctly";
      }
    } finally {
      clearTimeout(wakeTimer);
      renderAgentCard(agent);
      updateOverall();
    }
  }

  async function checkAll() {
    if (state.checking) return;
    state.checking = true;
    $("recheck-btn").disabled = true;
    setPill($("overall-status"), "checking", "Checking agents…");
    await Promise.all(state.agents.map(checkAgent));
    state.lastChecked = new Date();
    $("meta-checked").textContent = fmtTime(state.lastChecked);
    $("recheck-btn").disabled = false;
    state.checking = false;
    updateOverall();
    updateProtocolMeta();
  }

  function updateOverall() {
    const total = state.agents.length;
    const online = state.agents.filter(a => a.status === "online").length;
    const waking = state.agents.some(a => a.status === "waking");
    const checking = state.agents.some(a => a.status === "checking");
    const pill = $("overall-status");
    if (waking) setPill(pill, "waking", "Service waking up…");
    else if (checking) setPill(pill, "checking", "Checking agents…");
    else if (online === total) setPill(pill, "online", `${online}/${total} agents online`);
    else if (online === 0) setPill(pill, "offline", `0/${total} agents online`);
    else setPill(pill, "degraded", `${online}/${total} agents online`);
  }

  function updateProtocolMeta() {
    const versions = [...new Set(state.agents.filter(a => a.card).map(a => a.card.protocolVersion))];
    const transports = [...new Set(state.agents.filter(a => a.card).map(a => a.card.preferredTransport).filter(Boolean))];
    $("meta-protocol").textContent = versions.length
      ? `A2A ${versions.join(", ")}${transports.length ? ` · ${transports.join(", ")}` : ""}`
      : "Unavailable";
  }

  // ---------------------------------------------------------------- registry cards
  const STATUS_LABEL = { checking: "Checking", waking: "Waking up", online: "Online", degraded: "Degraded", offline: "Offline" };

  function renderAgentGrid() {
    const grid = clear($("agent-grid"));
    state.agents.forEach(agent => {
      agent.el = h("article", { class: "agent-card", "aria-label": agent.ui.fallbackName });
      grid.appendChild(agent.el);
      renderAgentCard(agent);
    });
  }

  function renderAgentCard(agent) {
    const el = agent.el;
    if (!el) return;
    clear(el);
    el.dataset.state = agent.status;
    const card = agent.card;
    const name = card?.name || agent.name || agent.ui.fallbackName;
    const skills = card?.skills || [];

    el.append(
      h("div", { class: "agent-top" },
        h("span", { class: "agent-icon" }, icon(agent.ui.icon)),
        statusPill(agent.status, STATUS_LABEL[agent.status])
      ),
      h("h3", { class: "agent-name", text: name }),
      h("p", { class: "agent-blurb", text: agent.ui.blurb || card?.description || "" }),
      h("dl", { class: "agent-facts" },
        h("div", null, h("dt", { text: "Skill" }), h("dd", null,
          skills.length ? skills.map(s => h("span", { class: "chip mono", title: s.name || "", text: s.id })) : h("span", { class: "muted", text: agent.status === "checking" || agent.status === "waking" ? "…" : "–" })
        )),
        h("div", null, h("dt", { text: "Protocol" }), h("dd", { text: card ? `A2A ${card.protocolVersion}${card.preferredTransport ? ` · ${card.preferredTransport}` : ""}` : "–" })),
        h("div", null, h("dt", { text: "Endpoint" }), h("dd", { class: "mono", text: `POST ${agent.path}` })),
        h("div", null, h("dt", { text: "Check" }), h("dd", { class: "check-detail" },
          h("span", { text: agent.detail }),
          agent.cardMs !== null && agent.status !== "checking" && agent.status !== "waking" ? h("span", { class: "muted", text: ` · card ${fmtMs(agent.cardMs)}` }) : null
        ))
      ),
      h("div", { class: "agent-actions" },
        h("button", { class: "btn btn-ghost", type: "button", onclick: () => openCardViewer(agent) }, icon("card"), "View Agent Card"),
        h("button", { class: "btn btn-primary", type: "button", onclick: () => selectAgentForTest(agent.path) }, icon("play"), "Test Agent")
      )
    );
  }

  // ---------------------------------------------------------------- card viewer
  let lastFocus = null;
  async function openCardViewer(agent) {
    lastFocus = document.activeElement;
    const drawer = $("card-drawer");
    $("drawer-title").textContent = agent.card?.name || agent.ui.fallbackName;
    const body = clear($("drawer-body"));
    body.appendChild(h("div", { class: "progress" }, h("span", { class: "spinner", "aria-hidden": "true" }), h("span", { text: `GET ${agent.cardPath}` })));
    $("drawer-backdrop").hidden = false;
    drawer.hidden = false;
    requestAnimationFrame(() => { drawer.classList.add("open"); $("drawer-backdrop").classList.add("open"); });
    $("drawer-close").focus();

    const wake = setTimeout(() => {
      const p = body.querySelector(".progress span:last-child");
      if (p) p.textContent = WAKE_MESSAGE;
    }, WAKE_NOTICE_MS);
    const r = await timedFetch(agent.cardPath, { headers: { Accept: "application/json" } });
    clearTimeout(wake);
    if (drawer.hidden) return;
    clear(body);

    let card = null;
    if (r.ok) { try { card = JSON.parse(r.text); } catch { card = null; } }
    const fetchLine = h("p", { class: "fetch-line mono" },
      `GET ${location.origin}${agent.cardPath}`,
      h("span", { class: "muted", text: `  ·  HTTP ${r.status ?? "–"}  ·  ${fmtMs(r.ms)}` }));
    body.appendChild(fetchLine);

    if (!r.ok || r.status !== 200 || !card || typeof card !== "object") {
      body.appendChild(errorBox(
        !r.ok ? (r.error === "timeout" ? "Request timed out" : "Agent Card unreachable") : r.status !== 200 ? `HTTP ${r.status}` : "Invalid Agent Card JSON",
        !r.ok ? (r.errorMessage || "Network error") : "The response could not be read as an Agent Card.",
        r.text ? r.text.slice(0, 500) : null
      ));
      return;
    }
    agent.card = card;
    renderAgentCard(agent);
    $("drawer-title").textContent = card.name || agent.ui.fallbackName;

    body.append(
      card.description ? h("p", { class: "drawer-desc", text: card.description }) : null,
      h("dl", { class: "kv" },
        kv("Version", card.version),
        kv("Protocol version", card.protocolVersion),
        kv("Transport", card.preferredTransport),
        kv("Endpoint", card.url, true),
        kv("Provider", card.provider ? [card.provider.organization, card.provider.url].filter(Boolean).join(" · ") : null),
        kv("Streaming", card.capabilities && "streaming" in card.capabilities ? (card.capabilities.streaming ? "Supported" : "Not supported") : null),
        kv("Input modes", Array.isArray(card.defaultInputModes) ? card.defaultInputModes.join(", ") : null),
        kv("Output modes", Array.isArray(card.defaultOutputModes) ? card.defaultOutputModes.join(", ") : null)
      ),
      h("h3", { class: "drawer-sub", text: `Skills (${Array.isArray(card.skills) ? card.skills.length : 0})` }),
      ...(Array.isArray(card.skills) ? card.skills : []).map(s => h("div", { class: "skill" },
        h("div", { class: "skill-head" }, h("strong", { text: s.name || s.id }), h("span", { class: "chip mono", text: s.id })),
        s.description ? h("p", { text: s.description }) : null,
        Array.isArray(s.tags) && s.tags.length ? h("div", { class: "tags" }, s.tags.map(t => h("span", { class: "tag", text: t }))) : null,
        Array.isArray(s.examples) && s.examples.length ? h("div", { class: "examples" },
          h("span", { class: "muted", text: "Examples" }),
          s.examples.map(ex => h("button", { class: "example-btn", type: "button", title: "Load into the playground", onclick: () => { closeCardViewer(); selectAgentForTest(agent.path, ex); } }, icon("play"), ex))
        ) : null
      )),
      (() => {
        const details = h("details", { class: "raw" },
          h("summary", null, "Raw Agent Card JSON"),
          h("div", { class: "raw-tools" }, copyButton(() => JSON.stringify(card, null, 2), "Copy JSON")),
          jsonBlock(card)
        );
        return details;
      })()
    );
  }
  function kv(label, value, mono) {
    if (value === null || value === undefined || value === "") return null;
    return h("div", null, h("dt", { text: label }), h("dd", { class: mono ? "mono" : null, text: String(value) }));
  }
  function closeCardViewer() {
    const drawer = $("card-drawer");
    if (drawer.hidden) return;
    drawer.classList.remove("open");
    $("drawer-backdrop").classList.remove("open");
    setTimeout(() => { drawer.hidden = true; $("drawer-backdrop").hidden = true; }, 200);
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  // ---------------------------------------------------------------- playground
  function agentByPath(p) { return state.agents.find(a => a.path === p); }
  function agentName(p) { const a = agentByPath(p); return a?.card?.name || a?.name || a?.ui.fallbackName || p; }

  function renderPlayground() {
    const sel = clear($("agent-select"));
    state.agents.forEach(a => sel.appendChild(h("option", { value: a.path, text: `${agentName(a.path)}  ·  ${a.path}` })));
    renderScenarios();
  }

  function renderScenarios() {
    const list = clear($("scenario-list"));
    const selected = $("agent-select").value;
    SCENARIOS.filter(s => agentByPath(s.path)).forEach(s => {
      list.appendChild(h("button", {
        class: `scenario${s.path === selected ? " is-current" : ""}`,
        type: "button",
        title: `Load into the request box for ${agentName(s.path)}`,
        onclick: () => selectAgentForTest(s.path, s.text, false)
      },
        h("span", { class: "scenario-agent", text: `${agentName(s.path).replace(/ Agent$/, "")} ${s.tag}` }),
        h("span", { class: "scenario-text", text: s.text })
      ));
    });
  }

  function selectAgentForTest(path, text, scroll = true) {
    $("agent-select").value = path;
    renderScenarios();
    if (typeof text === "string") {
      $("prompt-input").value = text;
      updateCharCount();
    }
    hidePromptError();
    if (scroll) $("playground").scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    $("prompt-input").focus({ preventScroll: true });
  }
  const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function updateCharCount() {
    const len = $("prompt-input").value.length;
    $("char-count").textContent = `${len} / ${Core.MAX_PROMPT_LENGTH}`;
  }
  function showPromptError(msg) { const e = $("prompt-error"); e.textContent = msg; e.hidden = false; }
  function hidePromptError() { $("prompt-error").hidden = true; }

  // One real A2A call. Never throws; always resolves to a record.
  async function executeCall(path, text, source) {
    const request = Core.buildMessageSendRequest(text);
    const rec = {
      seq: ++state.seq,
      source,
      agentPath: path,
      agentName: agentName(path),
      prompt: text,
      endpoint: `${location.origin}${path}`,
      method: request.method,
      request,
      requestId: request.id,
      messageId: request.params.message.messageId,
      startedAt: new Date(),
      ms: null,
      httpStatus: null,
      rawText: "",
      verdict: null,
      ok: false,
      outcome: null
    };
    const r = await timedFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(request)
    });
    rec.ms = r.ms;
    if (!r.ok) {
      rec.outcome = r.error === "timeout" ? "timeout" : "network-error";
      rec.verdict = {
        ok: false,
        outcome: rec.outcome,
        title: r.error === "timeout" ? `No response after ${TIMEOUT_MS / 1000} s` : "Agent endpoint unreachable",
        message: r.error === "timeout"
          ? "The agent did not answer in time. If the service was asleep it may still be starting; retry shortly."
          : `The browser could not reach ${path}${r.errorMessage ? ` (${r.errorMessage})` : ""}. Check your connection or the Render service.`,
        checks: {}
      };
    } else {
      rec.httpStatus = r.status;
      rec.rawText = r.text;
      rec.verdict = Core.interpretResponse({ httpStatus: r.status, bodyText: r.text, requestId: request.id });
      rec.ok = rec.verdict.ok;
      rec.outcome = rec.verdict.outcome;
    }
    addHistory(rec);
    return rec;
  }

  async function runPlayground(ev) {
    ev.preventDefault();
    if (state.running) return;
    const path = $("agent-select").value;
    if (!agentByPath(path)) { showPromptError("Select an agent."); return; }
    updateCharCount();
    const v = Core.validatePrompt($("prompt-input").value);
    if (!v.ok) { showPromptError(v.error); $("prompt-input").focus(); return; }
    hidePromptError();

    state.running = true;
    const btn = $("run-btn");
    btn.disabled = true;
    btn.querySelector(".btn-text").textContent = "Running…";
    const progress = $("run-progress");
    const ptext = $("run-progress-text");
    progress.hidden = false;
    progress.dataset.state = "running";
    ptext.textContent = `Sending A2A message/send to ${agentName(path)}…`;
    const t0 = performance.now();
    const ticker = setInterval(() => {
      const s = Math.floor((performance.now() - t0) / 1000);
      if (performance.now() - t0 >= WAKE_NOTICE_MS) {
        progress.dataset.state = "waking";
        ptext.textContent = `${WAKE_MESSAGE} (${s} s)`;
      }
    }, 500);
    showResultLoading(path);

    try {
      const rec = await executeCall(path, v.text, "playground");
      renderResult(rec);
    } finally {
      clearInterval(ticker);
      progress.hidden = true;
      btn.disabled = false;
      btn.querySelector(".btn-text").textContent = "Run Agent";
      state.running = false;
    }
  }

  // ---------------------------------------------------------------- results
  function setTab(name) {
    state.activeTab = name;
    const biz = name === "business";
    $("tab-business").setAttribute("aria-selected", String(biz));
    $("tab-technical").setAttribute("aria-selected", String(!biz));
    $("tab-business").tabIndex = biz ? 0 : -1;
    $("tab-technical").tabIndex = biz ? -1 : 0;
    $("view-business").hidden = !biz;
    $("view-technical").hidden = biz;
  }

  function renderEmptyResult() {
    $("result-summary").hidden = true;
    const empty = () => h("div", { class: "empty-state" },
      h("span", { class: "empty-icon" }, icon("bolt")),
      h("p", { class: "empty-title", text: "No request yet" }),
      h("p", { class: "muted", text: "Pick a demo scenario or type a request, then select Run Agent. The live A2A response appears here." }));
    clear($("view-business")).appendChild(empty());
    clear($("view-technical")).appendChild(empty());
  }

  function showResultLoading(path) {
    const sum = clear($("result-summary"));
    sum.hidden = false;
    sum.append(h("span", { class: "result-pill", dataset: { tone: "neutral" } }, h("span", { class: "spinner sm", "aria-hidden": "true" }), "Running"), h("span", { class: "sum-agent", text: agentName(path) }));
    const box = () => h("div", { class: "loading-box" }, h("span", { class: "spinner", "aria-hidden": "true" }), h("span", { text: `Waiting for ${agentName(path)}…` }));
    clear($("view-business")).appendChild(box());
    clear($("view-technical")).appendChild(box());
  }

  function renderResult(rec) {
    state.current = rec;
    // Summary bar
    const sum = clear($("result-summary"));
    sum.hidden = false;
    sum.append(
      outcomePill(rec),
      h("span", { class: "sum-agent", text: rec.agentName }),
      h("span", { class: "sum-item" }, icon("clock"), fmtMs(rec.ms)),
      h("span", { class: "sum-item", text: `HTTP ${rec.httpStatus ?? "–"}` }),
      h("span", { class: "sum-item mono", title: rec.requestId }, `id ${shortId(rec.requestId)}`),
      h("span", { class: "sum-time muted", text: fmtTime(rec.startedAt) })
    );
    renderBusiness(rec);
    renderTechnical(rec);
    // Highlight the history row
    document.querySelectorAll("#history-body tr").forEach(tr => tr.classList.toggle("is-current", Number(tr.dataset.seq) === rec.seq));
  }

  function errorBox(title, message, detail, retry) {
    return h("div", { class: "error-box", role: "alert" },
      h("div", { class: "error-head" }, icon("alert"), h("strong", { text: title })),
      h("p", { text: message }),
      detail ? h("pre", { class: "code small", text: detail }) : null,
      retry ? h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: retry }, icon("refresh"), "Retry") : null
    );
  }

  function renderBusiness(rec) {
    const view = clear($("view-business"));
    const v = rec.verdict;
    if (!rec.ok) {
      const detail = v.error ? `code: ${v.error.code}\nmessage: ${v.error.message}${v.error.data !== undefined ? `\ndata: ${JSON.stringify(v.error.data)}` : ""}` :
        (rec.rawText && !v.checks?.isJson ? rec.rawText.slice(0, 400) : null);
      const retryable = ["timeout", "network-error", "http-error"].includes(rec.outcome);
      view.appendChild(errorBox(v.title, v.message, detail, retryable ? () => retry(rec) : null));
      if (v.text) view.appendChild(responseQuote(rec, v.text));
      return;
    }

    const parsed = Core.parseBusiness(rec.agentPath, v.text);
    if (parsed.headline) {
      view.appendChild(h("div", { class: "decision", dataset: { tone: parsed.headline.tone } },
        h("span", { class: "decision-icon" }, icon(parsed.headline.tone === "good" ? "check" : parsed.headline.tone === "neutral" ? "agent" : "alert")),
        h("div", null, h("span", { class: "eyebrow", text: `${rec.agentName} decision` }), h("strong", { text: parsed.headline.label }))
      ));
    }
    if (v.kind === "task") {
      view.appendChild(h("p", { class: "muted small", text: `A2A task · state: ${v.taskState || "unknown"}` }));
    }
    if (parsed.fields.length) {
      view.appendChild(h("dl", { class: "fields" }, parsed.fields.map(f =>
        h("div", { class: "field", dataset: f.tone ? { tone: f.tone } : null }, h("dt", { text: f.label }), h("dd", { text: f.value }))
      )));
    }
    if (v.text) view.appendChild(responseQuote(rec, v.text));
    else view.appendChild(h("p", { class: "muted", text: "The agent returned a result with no text parts." }));
    view.appendChild(h("p", { class: "footnote", text: "Fields are read from the agent's own reply. Only values present in the response are shown." }));
  }

  function responseQuote(rec, text) {
    const masked = Core.maskPan(text);
    return h("figure", { class: "quote" },
      h("figcaption", null, h("span", { class: "eyebrow", text: "Agent response" })),
      h("blockquote", { text: masked }),
      masked !== text ? h("p", { class: "footnote", text: "PAN masked for display, matching the Agent Fabric gateway policy. This direct call bypasses the gateway, so the Technical View shows the raw, unmasked response." }) : null
    );
  }

  function renderTechnical(rec) {
    const view = clear($("view-technical"));
    const v = rec.verdict;
    const checks = v.checks || {};
    const checkChip = (ok, label) => h("span", { class: "check-chip", dataset: { tone: ok ? "good" : "bad" } }, icon(ok ? "check" : "alert"), label);

    view.append(
      h("dl", { class: "kv tech-kv" },
        kv("Endpoint", `POST ${rec.endpoint}`, true),
        kv("JSON-RPC method", rec.method, true),
        kv("Request ID", rec.requestId, true),
        kv("Message ID", rec.messageId, true),
        kv("HTTP status", rec.httpStatus ?? "No HTTP response"),
        kv("Duration", `${fmtMs(rec.ms)} (browser round trip)`),
        kv("Response type", v.kind ? (v.kind === "task" ? `task (${v.taskState || "unknown"})` : v.kind) : outcomeLabel(rec.outcome))
      ),
      rec.httpStatus !== null ? h("div", { class: "checks-line" },
        checkChip(checks.httpOk, "HTTP 2xx"),
        checkChip(checks.isJson, "Valid JSON"),
        checkChip(checks.jsonrpc, 'jsonrpc "2.0"'),
        checkChip(checks.idMatch, "ID matches request")
      ) : null
    );

    if (!rec.ok) {
      view.appendChild(h("div", { class: "tech-error" },
        h("h3", { class: "block-title", text: "Error details" }),
        h("pre", { class: "code small", text: [
          `outcome: ${rec.outcome}`,
          `title: ${v.title}`,
          `message: ${v.message}`,
          v.error ? `json-rpc error: ${JSON.stringify(v.error)}` : null
        ].filter(Boolean).join("\n") })));
    }

    view.append(
      h("div", { class: "block-head" }, h("h3", { class: "block-title", text: "Request payload" }),
        h("div", { class: "block-tools" }, copyButton(() => JSON.stringify(rec.request, null, 2), "Copy"), copyButton(() => Core.curlFor(rec.endpoint, rec.request), "Copy as cURL"))),
      jsonBlock(rec.request),
      h("div", { class: "block-head" }, h("h3", { class: "block-title", text: rec.httpStatus !== null ? "Raw response" : "Raw response (none received)" }),
        rec.rawText ? h("div", { class: "block-tools" }, copyButton(() => rec.rawText, "Copy")) : null),
      rec.httpStatus !== null ? jsonBlock(undefined, rec.rawText) : h("pre", { class: "code", text: "(no response body)" })
    );
  }

  async function retry(rec) {
    if (rec.source === "playground" || rec.source === "history") {
      selectAgentForTest(rec.agentPath, rec.prompt, false);
      $("run-btn").click();
    } else {
      showResultLoading(rec.agentPath);
      renderResult(await executeCall(rec.agentPath, rec.prompt, rec.source));
    }
  }

  // ---------------------------------------------------------------- deal desk checks
  function checksPrompts() {
    const deal = $("checks-deal").value.trim().toUpperCase();
    const discRaw = $("checks-discount").value.trim();
    return {
      deal, discRaw,
      calls: [
        { path: "/pricing", text: `Can ${deal} get ${discRaw}% discount?` },
        { path: "/credit", text: `Credit check for ${deal}` },
        { path: "/contract", text: `Draft contract for ${deal} with ${discRaw}% discount` }
      ].filter(c => agentByPath(c.path))
    };
  }
  function validateChecks() {
    const { deal, discRaw } = checksPrompts();
    if (!/^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(deal) || deal.length < 2) return "Enter a deal ID such as ACME-Q4 (letters, digits and hyphens).";
    const d = Number(discRaw);
    if (discRaw === "" || !Number.isFinite(d) || d < 0 || d > 100) return "Enter a discount between 0 and 100.";
    return null;
  }
  function renderChecksPrompts() {
    const ol = clear($("checks-prompts"));
    const err = validateChecks();
    if (err) return;
    checksPrompts().calls.forEach(c => ol.appendChild(h("li", null,
      h("span", { class: "chip", text: agentName(c.path) }), h("span", { class: "mono", text: c.text }))));
  }

  async function runChecks(ev) {
    ev.preventDefault();
    if (state.checksRunning) return;
    const err = validateChecks();
    const errEl = $("checks-error");
    if (err) { errEl.textContent = err; errEl.hidden = false; return; }
    errEl.hidden = true;
    const { calls } = checksPrompts();

    state.checksRunning = true;
    const btn = $("checks-btn");
    btn.disabled = true;
    btn.querySelector(".btn-text").textContent = "Running 3 agents…";
    const results = clear($("checks-results"));
    const summary = $("checks-summary");
    summary.hidden = false;
    clear(summary).append(h("span", { class: "spinner sm", "aria-hidden": "true" }), h("span", { id: "checks-summary-text", text: `Calling ${calls.length} agents in parallel…` }));

    const slots = calls.map(c => {
      const slot = h("article", { class: "check-card", dataset: { state: "running" } },
        h("div", { class: "check-head" },
          h("span", { class: "agent-icon sm" }, icon(agentByPath(c.path).ui.icon)),
          h("strong", { text: agentName(c.path) }),
          h("span", { class: "result-pill", dataset: { tone: "neutral" } }, h("span", { class: "spinner sm", "aria-hidden": "true" }), "Running")),
        h("p", { class: "mono small muted", text: c.text }));
      results.appendChild(slot);
      return slot;
    });

    const t0 = performance.now();
    const wake = setInterval(() => {
      const el = $("checks-summary-text");
      if (el && performance.now() - t0 >= WAKE_NOTICE_MS) el.textContent = `${WAKE_MESSAGE} (${Math.floor((performance.now() - t0) / 1000)} s)`;
    }, 500);

    try {
      const recs = await Promise.all(calls.map((c, i) => executeCall(c.path, c.text, "checks").then(rec => {
        fillCheckCard(slots[i], rec);
        return rec;
      })));
      const total = performance.now() - t0;
      const sumIndividual = recs.reduce((s, r) => s + (r.ms || 0), 0);
      const okCount = recs.filter(r => r.ok).length;
      clear(summary).append(
        h("span", { class: "result-pill", dataset: { tone: okCount === recs.length ? "good" : okCount === 0 ? "bad" : "warn" } },
          icon(okCount === recs.length ? "check" : "alert"), `${okCount}/${recs.length} succeeded`),
        h("span", { class: "sum-item" }, icon("clock"), `Overall elapsed ${fmtMs(total)}`),
        h("span", { class: "sum-item muted", text: `Sum of individual calls ${fmtMs(sumIndividual)} (run in parallel)` })
      );
    } finally {
      clearInterval(wake);
      btn.disabled = false;
      btn.querySelector(".btn-text").textContent = "Run Deal Desk Checks";
      state.checksRunning = false;
    }
  }

  // The fields each agent's summary card shows first in Deal Desk Checks
  const CHECK_FIELDS = {
    "/pricing": ["Requested discount", "Margin impact", "Approval requirement"],
    "/credit": ["Risk level", "Credit limit check", "Recommendation"],
    "/contract": ["Draft ID", "Contract template", "Final price", "Suggested terms"]
  };

  function fillCheckCard(slot, rec) {
    slot.dataset.state = rec.ok ? "ok" : "failed";
    const head = slot.querySelector(".check-head");
    head.replaceChild(outcomePill(rec), head.querySelector(".result-pill"));
    head.appendChild(h("span", { class: "check-ms", text: fmtMs(rec.ms) }));

    if (rec.ok) {
      const parsed = Core.parseBusiness(rec.agentPath, rec.verdict.text);
      if (parsed.headline) slot.appendChild(h("div", { class: "decision compact", dataset: { tone: parsed.headline.tone } }, h("strong", { text: parsed.headline.label })));
      const priority = (CHECK_FIELDS[rec.agentPath] || []).map(l => parsed.fields.find(f => f.label === l)).filter(Boolean);
      const keyFields = priority.length >= 2 ? priority
        : parsed.fields.filter(f => !["Deal", "Customer", "PAN (masked in this view)"].includes(f.label)).slice(0, 4);
      if (keyFields.length) {
        slot.appendChild(h("dl", { class: "mini-fields" }, keyFields.map(f => h("div", null, h("dt", { text: f.label }), h("dd", { text: f.value })))));
      } else {
        slot.appendChild(h("p", { class: "small", text: Core.maskPan(rec.verdict.text) }));
      }
    } else {
      slot.appendChild(h("p", { class: "check-error", text: `${rec.verdict.title}: ${rec.verdict.message}` }));
    }
    slot.appendChild(h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { renderResult(rec); $("results").scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" }); } }, "Open in results", ));
  }

  // ---------------------------------------------------------------- history + counters
  const SOURCE_TAG = { checks: "Checks", explain: "Explain" };

  function addHistory(rec) {
    state.history.unshift(rec);
    if (state.history.length > HISTORY_LIMIT) state.history.length = HISTORY_LIMIT;
    renderHistory();
    renderCounters();
  }

  function renderHistory() {
    const body = clear($("history-body"));
    $("history-empty").hidden = state.history.length > 0;
    state.history.forEach(rec => {
      const tr = h("tr", { tabindex: "0", dataset: { seq: rec.seq }, class: state.current?.seq === rec.seq ? "is-current" : null },
        h("td", { class: "nowrap", text: fmtTime(rec.startedAt) }),
        h("td", { class: "nowrap" }, rec.agentName, SOURCE_TAG[rec.source] ? h("span", { class: "tag tag-sm", text: SOURCE_TAG[rec.source] }) : null),
        h("td", { class: "prompt-cell", title: rec.prompt, text: rec.prompt }),
        h("td", null, outcomePill(rec)),
        h("td", { class: "num nowrap", text: fmtMs(rec.ms) }),
        h("td", { class: "mono nowrap", title: rec.requestId, text: shortId(rec.requestId) })
      );
      const open = () => { renderResult(rec); $("results").scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" }); };
      tr.addEventListener("click", open);
      tr.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      body.appendChild(tr);
    });
  }

  // Counters cover every test run this session, including ones cleared from the table.
  const counters = { success: 0, failed: 0, okMsTotal: 0 };
  function renderCounters() {
    const latest = state.history[0];
    if (latest && !latest.counted) {
      latest.counted = true;
      if (latest.ok) { counters.success++; counters.okMsTotal += latest.ms; } else counters.failed++;
    }
    $("kpi-success").textContent = String(counters.success);
    $("kpi-failed").textContent = String(counters.failed);
    $("kpi-avg").textContent = counters.success ? fmtMs(counters.okMsTotal / counters.success) : "–";
    $("kpi-avg-sub").textContent = counters.success ? `mean of ${counters.success} successful call${counters.success === 1 ? "" : "s"}` : "no successful calls yet";
  }

  // ---------------------------------------------------------------- notices
  function showNotice(text, tone) {
    const n = $("global-notice");
    clear(n).append(icon("alert"), h("span", { text }));
    n.dataset.tone = tone || "info";
    n.hidden = false;
  }

  // ---------------------------------------------------------------- pages
  // #data-sources opens the Data Sources & Business Rules page; anything else is the console.
  const PAGE_HASH = { console: "", data: "#data-sources" };
  function showPage(name, { updateHash = true } = {}) {
    const page = name === "data" ? "data" : "console";
    document.body.dataset.page = page;
    document.querySelectorAll(".page-tab").forEach(t => {
      const on = t.dataset.page === page;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
    });
    $("page-console").hidden = page !== "console";
    $("page-data").hidden = page !== "data";
    if (updateHash && location.hash !== PAGE_HASH[page]) {
      history.replaceState(null, "", `${location.pathname}${location.search}${PAGE_HASH[page]}`);
    }
    document.dispatchEvent(new CustomEvent("dealdesk:page", { detail: page }));
  }
  const pageFromHash = () => (location.hash === "#data-sources" ? "data" : "console");

  // ---------------------------------------------------------------- init
  function bindEvents() {
    document.querySelectorAll(".page-tab").forEach(t => t.addEventListener("click", () => showPage(t.dataset.page)));
    document.querySelector(".page-tabs").addEventListener("keydown", e => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const next = document.body.dataset.page === "data" ? "console" : "data";
        showPage(next);
        $(next === "data" ? "nav-data" : "nav-console").focus();
      }
    });
    window.addEventListener("hashchange", () => showPage(pageFromHash(), { updateHash: false }));
    $("playground-form").addEventListener("submit", runPlayground);
    $("agent-select").addEventListener("change", () => { renderScenarios(); hidePromptError(); });
    $("prompt-input").addEventListener("input", () => { updateCharCount(); hidePromptError(); });
    $("prompt-input").addEventListener("keydown", e => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $("playground-form").requestSubmit(); }
    });
    $("recheck-btn").addEventListener("click", checkAll);
    $("tab-business").addEventListener("click", () => setTab("business"));
    $("tab-technical").addEventListener("click", () => setTab("technical"));
    $("results").querySelector("[role=tablist]").addEventListener("keydown", e => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        setTab(state.activeTab === "business" ? "technical" : "business");
        $(state.activeTab === "business" ? "tab-business" : "tab-technical").focus();
      }
    });
    $("checks-form").addEventListener("submit", runChecks);
    $("checks-deal").addEventListener("input", () => { $("checks-error").hidden = true; renderChecksPrompts(); });
    $("checks-discount").addEventListener("input", () => { $("checks-error").hidden = true; renderChecksPrompts(); });
    $("history-clear").addEventListener("click", () => { state.history = []; renderHistory(); });
    $("drawer-close").addEventListener("click", closeCardViewer);
    $("drawer-backdrop").addEventListener("click", closeCardViewer);
    document.addEventListener("keydown", e => { if (e.key === "Escape") closeCardViewer(); });
    // Keep the status fresh during a long meeting (this also keeps the free-tier service awake).
    setInterval(() => { if (document.visibilityState === "visible") checkAll(); }, RECHECK_MS);
  }

  // Small toolkit shared with data-sources.js (same safe DOM builder, same A2A call path)
  window.DealDeskApp = {
    h, clear, icon, fmtMs, copyButton, errorBox, timedFetch, executeCall,
    agentByPath, agentsReady: null,
    openInResults(rec) { showPage("console"); renderResult(rec); $("results").scrollIntoView({ block: "start" }); }
  };

  async function init() {
    hydrateIcons(document);
    $("meta-url").textContent = location.origin;
    bindEvents();
    showPage(pageFromHash(), { updateHash: false });
    renderEmptyResult();
    setTab("business");
    updateCharCount();
    loadInfo();
    window.DealDeskApp.agentsReady = discoverAgents();
    await window.DealDeskApp.agentsReady;
    renderAgentGrid();
    renderPlayground();
    renderChecksPrompts();
    renderHistory();
    renderCounters();
    checkAll();
  }

  init();
})();
