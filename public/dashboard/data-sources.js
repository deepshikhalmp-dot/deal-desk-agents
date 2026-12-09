// Deal Desk console – "Data Sources & Business Rules" page.
// Everything shown comes from GET /dashboard/api/data-sources and
// GET /dashboard/api/explain (built from data.js, rules.js and the agents'
// own evaluate() functions). Nothing about the rules is hardcoded here.
(() => {
  "use strict";

  const App = window.DealDeskApp;
  const Core = window.DealDeskCore;
  const { h, clear, icon } = App;
  const $ = id => document.getElementById(id);

  const AGENT_ICON = { pricing: "calculator", credit: "shield", contract: "document", sales: "cloud" };
  const STATUS = {
    live: { label: "Live", tone: "good" },
    integrated: { label: "Integrated", tone: "good" },
    planned: { label: "Planned Integration", tone: "muted" },
    proposed: { label: "Proposed Architecture", tone: "proposed" }
  };
  const STEP_STATUS = {
    input: { label: "Input", tone: "info" },
    met: { label: "Condition met", tone: "good" },
    "not-met": { label: "Not met", tone: "neutral" },
    "not-reached": { label: "Not reached", tone: "dim" },
    info: { label: "Reported", tone: "info" }
  };
  const DECISION_TONE = {
    APPROVED: "good", VP_APPROVAL_REQUIRED: "warn", NOT_ALLOWED: "bad",
    CREDIT_APPROVED: "good", SECURED_TERMS: "bad",
    TEMPLATE_STANDARD: "good", TEMPLATE_EXTENDED: "neutral", TEMPLATE_SECURED: "warn", CANNOT_DRAFT: "bad",
    NEEDS_INPUT: "neutral", DEAL_INFO: "neutral"
  };

  const state = { data: null, loading: null, archView: "poc", agent: "pricing", firedRule: {}, simRunning: false };

  // ---------------------------------------------------------------- small pieces
  const mockBadge = text => h("span", { class: "mock-badge" }, icon("database"), text || "MOCK DATA – POC");
  const statusBadge = key => {
    const s = STATUS[key] || { label: key, tone: "muted" };
    return h("span", { class: "state-badge", dataset: { tone: s.tone } }, s.label);
  };
  const chip = (text, extra) => h("span", { class: `chip mono${extra ? ` ${extra}` : ""}`, text });
  const card = (title, ...children) => h("div", { class: "ds-card" }, title ? h("h3", { class: "ds-card-title", text: title }) : null, ...children);
  function table(columns, rows, opts = {}) {
    return h("div", { class: "table-wrap ds-table-wrap" }, h("table", { class: "ds-table" },
      h("thead", null, h("tr", null, columns.map(c => h("th", { scope: "col", text: c })))),
      h("tbody", null, rows.map(r => h("tr", { class: opts.rowClass ? opts.rowClass(r) : null }, r.map((cell, i) =>
        h("td", { class: opts.cellClass ? opts.cellClass(i) : null }, cell instanceof Node ? cell : String(cell))))))
    ));
  }

  // ---------------------------------------------------------------- loading
  async function load() {
    if (state.data) return state.data;
    if (state.loading) return state.loading;
    state.loading = (async () => {
      $("ds-loading").hidden = false;
      $("ds-error").hidden = true;
      const r = await App.timedFetch("/dashboard/api/data-sources", { headers: { Accept: "application/json" } });
      let data = null;
      if (r.ok && r.status === 200) { try { data = JSON.parse(r.text); } catch { data = null; } }
      $("ds-loading").hidden = true;
      if (!data || !Array.isArray(data.agents)) {
        const box = clear($("ds-error"));
        box.hidden = false;
        box.appendChild(App.errorBox(
          r.ok ? `HTTP ${r.status}` : "Data sources unavailable",
          r.ok ? "The data-sources endpoint did not return a valid summary." : "Could not reach /dashboard/api/data-sources. The service may be starting; retry in a few seconds.",
          null,
          () => { state.loading = null; load(); }
        ));
        state.loading = null;
        return null;
      }
      state.data = data;
      render();
      $("ds-content").hidden = false;
      return data;
    })();
    return state.loading;
  }

  function render() {
    renderTruth();
    renderArchitecture();
    renderAgentTabs();
    renderAgentDetail();
    renderSimulatorControls();
  }

  // ---------------------------------------------------------------- source of truth
  function renderTruth() {
    const t = state.data.sourceOfTruth;
    clear($("ds-truth")).append(
      h("div", { class: "truth-icon" }, icon("database")),
      h("div", { class: "truth-body" },
        h("div", { class: "truth-head" }, mockBadge(t.badge), h("span", { class: "truth-file" }, "Source of truth: ", h("code", { text: t.file }))),
        h("p", { class: "truth-text", text: t.statement })
      )
    );
  }

  // ---------------------------------------------------------------- architecture
  function setArchView(view) {
    state.archView = view;
    document.querySelectorAll("#arch-tab-poc, #arch-tab-prod").forEach(b => {
      const on = b.dataset.view === view;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    renderArchitecture();
  }

  function renderArchitecture() {
    const view = clear($("arch-view"));
    view.dataset.view = state.archView;
    view.appendChild(state.archView === "poc" ? pocDiagram() : productionDiagram());
  }

  function tier(label, ...children) {
    return h("div", { class: "tier" }, h("span", { class: "tier-label", text: label }), h("div", { class: "tier-body" }, ...children));
  }
  const connector = text => h("div", { class: "connector", "aria-hidden": "true" }, h("span"),
    h("div", { class: "connector-mid" }, icon("arrowDown", "connector-arrow"), text ? h("span", { class: "connector-text", text }) : null));

  function pocDiagram() {
    const poc = state.data.architecture.poc;
    const repo = poc.repository;

    const catChips = repo.categories.map(c => h("span", { class: "cat-chip mono", dataset: { cat: c }, text: c }));
    const highlight = reads => catChips.forEach(ch => ch.classList.toggle("is-lit", !!reads && reads.includes(ch.dataset.cat)));

    const repoNode = h("div", { class: "node node-repo" },
      h("div", { class: "node-head" }, h("span", { class: "node-icon" }, icon("database")), h("div", null, h("strong", { text: repo.name }), h("span", { class: "node-sub mono", text: repo.file })), mockBadge(repo.badge)),
      h("div", { class: "cat-row" }, h("span", { class: "muted small", text: "Data categories" }), ...catChips)
    );

    const agentNodes = poc.agents.map(a => {
      const node = h("button", { class: "node node-agent", type: "button", title: `Show ${a.name} details` },
        h("div", { class: "node-head" }, h("span", { class: "node-icon" }, icon(AGENT_ICON[a.key])), h("div", null, h("strong", { text: a.name }), h("span", { class: "node-sub mono", text: `POST ${a.path}` }))),
        h("div", { class: "reads" }, h("span", { class: "muted small", text: "Reads" }), a.reads.map(r => chip(r)))
      );
      node.addEventListener("mouseenter", () => highlight(a.reads));
      node.addEventListener("focus", () => highlight(a.reads));
      node.addEventListener("mouseleave", () => highlight(null));
      node.addEventListener("blur", () => highlight(null));
      node.addEventListener("click", () => { selectAgent(a.key); $("ds-agents").scrollIntoView({ behavior: "smooth", block: "start" }); });
      return node;
    });

    const protocolNode = h("div", { class: "node node-protocol" },
      h("div", { class: "node-head" }, h("span", { class: "node-icon" }, icon("protocol")), h("div", null, h("strong", { text: poc.protocol.name }), h("span", { class: "node-sub", text: poc.protocol.detail })), statusBadge(poc.protocol.status)),
      h("p", { class: "node-note", text: poc.protocol.note })
    );

    const consumerNodes = poc.consumers.map(c => h("div", { class: "node node-consumer", dataset: { status: c.status } },
      h("div", { class: "node-head" }, h("span", { class: "node-icon" }, icon("cloud")), h("div", null, h("strong", { text: c.name })), statusBadge(c.status)),
      h("p", { class: "node-text", text: c.detail }),
      c.evidence ? h("a", { class: "evidence", href: c.evidence.url, target: "_blank", rel: "noopener noreferrer" }, icon("external"), c.evidence.label) : null,
      c.note ? h("p", { class: "node-note", text: c.note }) : null
    ));

    return h("div", { class: "diagram" },
      tier("1 · Data", repoNode),
      connector("read by"),
      tier("2 · Agents", h("div", { class: "node-row cols-3" }, agentNodes)),
      connector("exposed through"),
      tier("3 · Protocol", protocolNode),
      connector("called by"),
      tier("4 · Integration", h("div", { class: "node-row cols-2" }, consumerNodes)),
      h("p", { class: "diagram-hint muted small" }, "Point at an agent to see which data.js categories it reads. Select it to open its rules.")
    );
  }

  function productionDiagram() {
    const prod = state.data.architecture.production;
    return h("div", { class: "diagram diagram-prod" },
      h("div", { class: "proposed-banner" }, statusBadge("proposed"), h("span", { text: prod.note })),
      h("div", { class: "prod-flow" },
        flowNode("cloud", "Salesforce Sales Agent", "Agentforce"),
        icon("arrowRight", "flow-arrow"),
        flowNode("layers", "MuleSoft Agent Fabric", "Broker and gateway policies"),
        icon("arrowRight", "flow-arrow"),
        flowNode("protocol", "A2A specialist agents", "Pricing · Credit · Contract")
      ),
      h("div", { class: "prod-map" },
        h("div", { class: "prod-map-head" }, h("span", { text: "Agent" }), h("span"), h("span", { text: "Proposed system of record" }), h("span", { text: "Replaces in POC" })),
        prod.mappings.map(m => h("div", { class: "prod-row" },
          h("div", { class: "prod-agent" }, h("span", { class: "node-icon sm" }, icon(AGENT_ICON[m.key] || "agent")), h("strong", { text: m.agent })),
          icon("arrowRight", "flow-arrow"),
          h("div", { class: "prod-target" }, h("strong", { text: m.target }), m.detail ? h("span", { class: "muted small", text: m.detail }) : null),
          h("div", { class: "prod-replaces" }, m.replaces.length ? m.replaces.map(r => chip(`data.js › ${r}`)) : h("span", { class: "muted small", text: "New source (no POC equivalent)" }))
        ))
      )
    );
  }
  const flowNode = (ic, title, sub) => h("div", { class: "flow-node" }, h("span", { class: "node-icon sm" }, icon(ic)), h("div", null, h("strong", { text: title }), h("span", { class: "muted small", text: sub })));

  // ---------------------------------------------------------------- agent details
  function renderAgentTabs() {
    const tabs = clear($("agent-tabs"));
    state.data.agents.forEach(a => tabs.appendChild(h("button", {
      class: "tab", role: "tab", type: "button", dataset: { agent: a.key },
      "aria-selected": String(a.key === state.agent), tabindex: a.key === state.agent ? "0" : "-1",
      onclick: () => selectAgent(a.key)
    }, a.name)));
  }

  function selectAgent(key) {
    state.agent = key;
    document.querySelectorAll("#agent-tabs .tab").forEach(t => {
      const on = t.dataset.agent === key;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
    });
    renderAgentDetail();
  }

  function renderAgentDetail() {
    const a = state.data.agents.find(x => x.key === state.agent);
    const el = clear($("agent-detail"));
    el.setAttribute("aria-label", a.name);
    const fired = state.firedRule[a.key];

    el.append(
      h("div", { class: "agent-banner" },
        h("span", { class: "agent-icon" }, icon(AGENT_ICON[a.key])),
        h("div", null, h("h3", { class: "agent-banner-title", text: a.name }), h("span", { class: "muted mono small", text: `POST ${a.path} · skill ${a.skillId}` })),
        mockBadge(a.source.badge)
      ),

      h("div", { class: "ds-grid two" },
        card("Data Source",
          h("dl", { class: "kv compact" },
            kv("File", h("code", { text: a.source.file })),
            kv("Data categories", h("span", null, a.source.reads.map(r => chip(r)))),
            kv("Type", a.source.type),
            kv("Contains", a.source.description)
          )
        ),
        card("Policy & thresholds",
          h("div", { class: "policy-list" }, a.policy.map(p => h("div", { class: "policy" },
            h("span", { class: "policy-value", text: p.value }),
            h("div", null, h("span", { class: "policy-label", text: p.label }), h("code", { class: "policy-ref", text: p.ref }))
          )))
        )
      ),

      card("Business rules",
        h("p", { class: "muted small card-sub", text: a.key === "contract" ? "Checked top to bottom; the first rule that matches decides." : "Every request goes through these rules in order." }),
        table(["Rule", "Condition", "Decision", "Meaning"],
          a.rules.map(r => [chip(r.id, r.id === fired ? "is-fired" : ""), r.condition, h("strong", { text: r.decision }), r.meaning]),
          { rowClass: row => (row[0].textContent === fired ? "is-fired" : null) }),
        fired ? h("p", { class: "fired-note small" }, icon("check"), `Highlighted: the rule that decided your last “Explain Decision” run.`) : null,
        h("h4", { class: "ds-sub", text: "Not implemented in the POC" }),
        h("ul", { class: "ni-list" }, a.notImplemented.map(n => h("li", null,
          h("span", { class: "state-badge", dataset: { tone: "muted" }, text: n.status }),
          h("div", null, h("strong", { text: n.name }), h("span", { class: "muted", text: ` ${n.detail}` }))
        )))
      ),

      h("div", { class: "ds-grid two" },
        card(`Source records · data.js › ${a.records.title}`,
          table(a.records.columns, a.records.rows),
          a.records.note ? h("p", { class: "muted small card-foot", text: a.records.note }) : null
        ),
        card("Calculations",
          h("ul", { class: "calc-list" }, a.calculations.map(c => h("li", null,
            h("strong", { text: c.name }), h("code", { class: "calc-formula", text: c.formula }),
            h("span", { class: "muted small mono", text: c.ref }),
            c.note ? h("span", { class: "calc-note small", text: c.note }) : null
          ))),
          a.influences ? h("div", null,
            h("h4", { class: "ds-sub", text: "Do pricing and credit affect the template?" }),
            h("ul", { class: "influence-list" }, a.influences.map(i => h("li", { dataset: { used: String(i.used) } },
              icon(i.used ? "check" : "alert"), h("div", null, h("strong", { text: i.from }), h("span", { class: "muted", text: ` ${i.detail}` }))
            )))
          ) : null
        )
      ),

      h("div", { class: "ds-grid two" },
        card("Example decision",
          h("p", { class: "example-prompt mono", text: `“${a.example.prompt}”` }),
          decisionPill(a.example.decision),
          h("blockquote", { class: "example-text", text: a.example.text }),
          h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => loadIntoSimulator(a.key, a.example.prompt) }, icon("play"), "Explain this decision")
        ),
        card(null,
          h("div", { class: "prod-card-head" }, h("h3", { class: "ds-card-title", text: "In production" }), statusBadge("proposed")),
          h("p", { class: "prod-card-target" }, icon("arrowRight"), h("strong", { text: a.production.target })),
          table(["POC source", "Proposed production source"], a.production.mappings.map(m => [h("code", { text: m.from }), m.to])),
          h("p", { class: "muted small card-foot", text: "Conceptual mapping only. No production system is connected." })
        )
      ),

      h("details", { class: "raw tech-details" },
        h("summary", null, "Technical details"),
        h("div", { class: "tech-grid" },
          techList("Source files", a.technical.files),
          techList("Functions", a.technical.functions),
          techList("Rule identifiers", a.rules.map(r => `${r.id} · ${r.name}`)),
          techList("Configuration", a.technical.config)
        )
      )
    );
  }
  function kv(label, value) {
    return h("div", null, h("dt", { text: label }), h("dd", null, value instanceof Node ? value : String(value ?? "–")));
  }
  const techList = (title, items) => h("div", null, h("h4", { class: "ds-sub", text: title }), h("ul", { class: "tech-list" }, items.map(i => h("li", { class: "mono", text: i }))));
  const decisionPill = d => h("div", { class: "decision compact", dataset: { tone: DECISION_TONE[d.code] || "neutral" } },
    h("strong", { text: d.label }), d.ruleId ? h("span", { class: "chip mono", text: d.ruleId }) : null);

  // ---------------------------------------------------------------- simulator
  function renderSimulatorControls() {
    const sim = state.data.simulator;
    const agentSel = clear($("sim-agent"));
    state.data.agents.forEach(a => agentSel.appendChild(h("option", { value: a.key, text: a.name })));
    agentSel.value = state.agent;
    const dealSel = clear($("sim-deal"));
    sim.deals.forEach(d => dealSel.appendChild(h("option", { value: d.id, text: `${d.id} · ${d.account}` })));
    syncSimulatorFields();
  }

  function syncSimulatorFields() {
    const sim = state.data.simulator;
    const agent = $("sim-agent").value;
    $("sim-discount-wrap").hidden = !sim.discountAgents.includes(agent);
    $("sim-secured-wrap").hidden = !sim.securedOptionAgents.includes(agent);
    $("sim-error").hidden = true;
  }

  // From an example prompt: pick agent, deal and discount, then run
  function loadIntoSimulator(agentKey, prompt) {
    $("sim-agent").value = agentKey;
    const deal = state.data.simulator.deals.find(d => prompt.toUpperCase().includes(d.id));
    if (deal) $("sim-deal").value = deal.id;
    const pct = prompt.match(/(\d+(?:\.\d+)?)\s*%/);
    if (pct) $("sim-discount").value = pct[1];
    $("sim-secured").checked = /secured|advance|high risk/i.test(prompt);
    syncSimulatorFields();
    $("ds-simulator").scrollIntoView({ behavior: "smooth", block: "start" });
    $("sim-form").requestSubmit();
  }

  async function runSimulator(ev) {
    ev.preventDefault();
    if (state.simRunning) return;
    const agent = $("sim-agent").value;
    const deal = $("sim-deal").value;
    const needsDiscount = state.data.simulator.discountAgents.includes(agent);
    const discount = $("sim-discount").value.trim();
    const err = $("sim-error");
    if (needsDiscount && (!/^\d{1,3}(\.\d{1,2})?$/.test(discount) || Number(discount) > 100)) {
      err.textContent = "Enter a discount from 0 to 100 (up to 2 decimals).";
      err.hidden = false;
      return;
    }
    err.hidden = true;

    state.simRunning = true;
    const btn = $("sim-btn");
    btn.disabled = true;
    btn.querySelector(".btn-text").textContent = "Explaining…";
    const out = clear($("sim-result"));
    out.appendChild(h("div", { class: "loading-box" }, h("span", { class: "spinner", "aria-hidden": "true" }), h("span", { text: "Evaluating rules and calling the live agent…" })));

    try {
      const qs = new URLSearchParams({ agent, deal });
      if (needsDiscount) qs.set("discount", discount);
      if (!$("sim-secured-wrap").hidden && $("sim-secured").checked) qs.set("secured", "1");
      const r = await App.timedFetch(`/dashboard/api/explain?${qs}`, { headers: { Accept: "application/json" } });
      let ex = null;
      if (r.ok) { try { ex = JSON.parse(r.text); } catch { ex = null; } }
      if (!r.ok || r.status !== 200 || !ex || ex.error) {
        clear(out).appendChild(App.errorBox(
          !r.ok ? "Explanation unavailable" : `HTTP ${r.status}`,
          ex?.error || (!r.ok ? "Could not reach /dashboard/api/explain." : "The explain endpoint returned an unexpected response."),
          null, null));
        return;
      }
      // Same request, sent to the real A2A endpoint
      await App.agentsReady;
      const live = await App.executeCall(ex.endpoint, ex.prompt, "explain");
      state.firedRule[ex.agent] = ex.decision.ruleId;
      selectAgent(ex.agent);   // so the rules table above highlights the rule that fired
      renderExplanation(ex, live);
    } finally {
      btn.disabled = false;
      btn.querySelector(".btn-text").textContent = "Explain Decision";
      state.simRunning = false;
    }
  }

  function renderExplanation(ex, live) {
    const out = clear($("sim-result"));
    const agentInfo = state.data.agents.find(a => a.key === ex.agent);
    const ruleById = Object.fromEntries(agentInfo.rules.map(r => [r.id, r]));
    const pathSteps = ex.steps.filter(s => s.status !== "info");
    const infoSteps = ex.steps.filter(s => s.status === "info");
    const tone = DECISION_TONE[ex.decision.code] || "neutral";

    // Live A2A comparison (PAN masked on both sides before comparing)
    const liveText = live.ok ? Core.maskPan(live.verdict.text) : null;
    const matches = live.ok && liveText === ex.text;

    const firedRule = ruleById[ex.decision.ruleId];

    out.append(
      h("div", { class: "sim-head" },
        h("div", null, h("span", { class: "eyebrow", text: `${ex.agentName} · request sent` }), h("p", { class: "mono sim-prompt", text: `“${ex.prompt}”` })),
        mockBadge(ex.source.badge)
      ),

      h("h4", { class: "ds-sub", text: "Decision path" }),
      h("ol", { class: "decision-path" },
        pathSteps.map(s => {
          const st = STEP_STATUS[s.status] || { label: s.status, tone: "info" };
          const isDecider = s.ruleId && s.ruleId === ex.decision.ruleId;
          return h("li", { class: `path-step${isDecider ? " is-decider" : ""}`, dataset: { tone: st.tone } },
            h("span", { class: "step-status", text: st.label }),
            h("strong", { class: "step-label", text: s.label }),
            h("span", { class: "step-detail", text: s.detail }),
            s.ruleId ? h("span", { class: "chip mono", text: s.ruleId }) : null
          );
        }),
        h("li", { class: "path-step path-final", dataset: { tone } },
          h("span", { class: "step-status", text: "Final outcome" }),
          h("strong", { class: "step-label", text: ex.decision.label }),
          ex.decision.ruleId ? h("span", { class: "chip mono", text: ex.decision.ruleId }) : null
        )
      ),

      h("div", { class: "ds-grid two" },
        card("Why this decision",
          h("p", { class: "why" },
            "Decision: ", h("strong", { text: ex.decision.label }), ". ",
            firedRule ? `Rule ${firedRule.id} (${firedRule.name}) applied: ${firedRule.condition}. ${firedRule.meaning}.` : "No business rule fired: the agent needed more information."
          ),
          h("ul", { class: "why-list" }, pathSteps.filter(s => s.status === "met" || s.status === "not-met").map(s =>
            h("li", null, h("strong", { text: `${s.label}: ` }), `${s.detail} `, h("span", { class: "why-answer", dataset: { tone: STEP_STATUS[s.status].tone }, text: s.status === "met" ? "Yes" : "No" }))
          )),
          infoSteps.length ? h("ul", { class: "why-list muted" }, infoSteps.map(s => h("li", null, h("strong", { text: `${s.label}: ` }), s.detail))) : null
        ),
        card("Data used",
          h("p", { class: "muted small card-sub" }, "Read from ", h("code", { text: ex.source.file }), ` by ${ex.source.function}`),
          table(["Field", "Value"], ex.dataUsed.map(d => [h("code", { text: d.ref }), d.value]))
        )
      ),

      card("Live A2A confirmation",
        live.ok
          ? h("div", { class: `match-line${matches ? "" : " is-mismatch"}` },
              icon(matches ? "check" : "alert"),
              h("strong", { text: matches ? "The live agent gave the same answer" : "The live answer differs from the explanation" }),
              h("span", { class: "muted", text: ` · POST ${ex.endpoint} · HTTP ${live.httpStatus} · ${App.fmtMs(live.ms)}` }))
          : App.errorBox(live.verdict.title, `${live.verdict.message} The decision path above comes from the server's own evaluation.`, null, null),
        live.ok ? h("blockquote", { class: "example-text", text: liveText }) : null,
        live.ok && liveText !== live.verdict.text ? h("p", { class: "muted small", text: "PAN masked for display." }) : null,
        h("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => App.openInResults(live) }, "Open request and response in the console")
      )
    );
  }

  // ---------------------------------------------------------------- wiring
  function bind() {
    document.querySelectorAll("#arch-tab-poc, #arch-tab-prod").forEach(b => b.addEventListener("click", () => setArchView(b.dataset.view)));
    $("sim-form").addEventListener("submit", runSimulator);
    $("sim-agent").addEventListener("change", syncSimulatorFields);
    $("sim-discount").addEventListener("input", () => { $("sim-error").hidden = true; });
    document.addEventListener("dealdesk:page", e => { if (e.detail === "data") load(); });
    if (document.body.dataset.page === "data") load();
  }

  bind();
})();
