# deal-desk-agents

Mock enterprise agents for the **Deal Desk** demo. They speak the [A2A protocol](https://a2a-protocol.org) (v0.3, JSON-RPC).

One Express server hosts three agents. Each agent pretends to be a back-office system:

| Agent | Path | Pretends to be | What it answers |
|---|---|---|---|
| Pricing Agent | `/pricing` | ERP / Finance | Is X% discount allowed on deal Y? Returns the decision and the margin impact |
| Credit Agent | `/credit` | Credit bureau / AR | Is the customer creditworthy? Returns risk, payment history, the credit limit check and a recommendation |
| Contract Agent | `/contract` | Legal / CLM | Drafts contract terms and returns a draft ID (`CTR-…`), template, final price and terms |

These agents are the bottom layer of the demo:

```mermaid
flowchart LR
    SF["Salesforce<br/>Deal Desk Agent"] --> BR["MuleSoft Agent Fabric<br/>Deal Desk Broker"]
    BR --> P["Pricing Agent"]
    BR --> C["Credit Agent"]
    BR --> K["Contract Agent"]
    subgraph this repo
      P
      C
      K
    end
```

| Repo | Layer |
|---|---|
| [deal-desk-salesforce](https://github.com/deepshikhalmp-dot/deal-desk-salesforce) | Agentforce agent and Apex action that sales reps use |
| [deal-desk-network](https://github.com/deepshikhalmp-dot/deal-desk-network) | Agent Fabric network and broker that call these agents |
| **deal-desk-agents** (this repo) | The three mock A2A agents |

## Business rules

All demo data is in [`data.js`](data.js). The decision logic that uses it is in [`rules.js`](rules.js), which all three agents share. Each rule has an ID (`PRC-…`, `CRD-…`, `CTR-…`).

**Discount policy (Pricing Agent).** The same policy applies to every deal:

| Requested discount | Decision |
|---|---|
| Up to 15% | `APPROVED`, within the rep's limit |
| Over 15%, up to 25% | `VP APPROVAL REQUIRED` |
| Over 25% | `NOT ALLOWED` |

Margin after the discount is reported for information only. It does not change the decision.

**Credit (Credit Agent).** It recommends secured terms (advance payment) when the customer's risk is `HIGH` or the deal amount exceeds the credit limit. Otherwise it approves standard terms.

**Contract template (Contract Agent):**
1. `secured` when the customer is high risk or the caller asks for secured terms.
2. Otherwise `extended` (3-year commitment) when the discount is over 15%.
3. Otherwise `standard`.

It refuses to draft anything above 25%.

**Demo deals:**

| Deal ID | Customer | Amount | Margin | Credit |
|---|---|---|---|---|
| `ACME-Q4` | Acme Retail | ₹50,00,000 | 35% | LOW risk, limit ₹80,00,000 |
| `GLOBEX-Q4` | Globex Corp | ₹20,00,000 | 22% | HIGH risk, limit ₹10,00,000 |

The credit data includes fake PAN numbers in clear text **on purpose**. The Agent Fabric network masks them at the gateway (`AAACA1234F` → `AAACA****F`) before the broker or the LLM sees them. This shows a governance policy at work.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/` | Lists the agents and their card URLs |
| `GET` | `/health` | Returns `{"status":"UP"}` |
| `GET` | `/<agent>/.well-known/agent-card.json` | A2A agent card |
| `POST` | `/<agent>` | A2A JSON-RPC, method `message/send` |
| `GET` | `/dashboard` | Agent testing console (see below) |
| `GET` | `/dashboard/api/info` | Runtime facts shown in the console header |
| `GET` | `/dashboard/api/data-sources` | Sanitized summary of data sources, thresholds and rules (PANs masked) |
| `GET` | `/dashboard/api/explain?agent=&deal=&discount=&secured=` | Runs one agent decision and returns the rules it checked |

The static copies in [`agent-cards/`](agent-cards) match the cards that were registered in the Agent Fabric network.

## Testing console

`/dashboard` is a browser console for demos: <https://deal-desk-agents.onrender.com/dashboard>.

- **Agent Registry.** Lists the agents from `GET /`. Each agent shows *Online* only after its Agent Card loads and its JSON-RPC endpoint answers a probe. The probe sends an unsupported method, so no business logic runs.
- **Agent Card viewer.** Fetches the live card and shows its fields, skills and raw JSON.
- **Agent Playground.** Sends a real A2A `message/send` request, with a new JSON-RPC `id` and `messageId` each time. The **Business View** shows fields read from the agent's reply. The **Technical View** shows the exact request, the raw response, the HTTP status, the duration and envelope checks.
- **Deal Desk Checks.** Calls the three agents in parallel, directly from the browser. This is *not* Agent Fabric orchestration.
- **Execution History.** Kept in browser memory only, along with the session counters.
- **Data Sources & Business Rules** (`/dashboard#data-sources`). Shows:
  - Where each agent's data comes from (`data.js`, labelled *MOCK DATA – POC*).
  - The thresholds and decision tables, the calculations, and what is *Not Implemented*.
  - The POC architecture, with the Agent Fabric and Salesforce integrations, next to a clearly labelled *Proposed* production architecture.
  - **How Does the Agent Decide?**: runs the agent's real `evaluate()` logic, shows the path through the rules, and sends the same request to the live A2A endpoint to confirm the answer matches.

  Everything on this page comes from `rules-summary.js`, which reads `data.js`, `rules.js` and the agents. None of it is hardcoded in the page.

The page calls the agents on the same origin, so no proxy is involved and no CORS setup is needed. A strict Content Security Policy is in place, and response text is never rendered as HTML. The Business View masks PANs the same way the Agent Fabric gateway does. The Technical View shows the raw response unmasked.

Files: [`dashboard.js`](dashboard.js) (routes), [`rules-summary.js`](rules-summary.js) (data sources and explain API), [`trace.js`](trace.js) (decision trace), [`public/dashboard/`](public/dashboard) (page, styles, `app.js`, `data-sources.js`, and `dashboard-core.js` for protocol and parsing).

## Run locally

```bash
npm install
npm start          # http://localhost:3000  (console: http://localhost:3000/dashboard)
npm test           # node:test: A2A routes, agent cards, demo scenarios, dashboard, rules and data-source APIs
```

Example request:

```bash
curl -s http://localhost:3000/pricing \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":"1","method":"message/send",
       "params":{"message":{"role":"user","messageId":"m1",
       "parts":[{"kind":"text","text":"Can ACME-Q4 get 20% discount?"}]}}}'
```

Reply text: `VP APPROVAL REQUIRED. ACME-Q4 (Acme Retail): 20% discount = ₹10,00,000 off ₹50,00,000. Margin drops from 35% to 18.8%. …`

## Deployment

The service is hosted on Render at `https://deal-desk-agents.onrender.com`. Render **auto-deploys from `main`**, so every push to `main` changes the live demo within seconds. Avoid pushing just before a demo.

The free tier sleeps when idle, so the first call after a quiet period can take up to a minute.

Requirements: Node.js 20 or later. The only dependency is `express`.
