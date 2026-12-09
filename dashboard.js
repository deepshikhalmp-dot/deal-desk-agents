// Deal Desk – A2A Agent Testing Console (served at /dashboard)
//
// The page is static HTML/CSS/JS from public/dashboard. The browser calls the
// existing A2A endpoints (/pricing, /credit, /contract) directly on the same
// origin, so there is no proxy here and no way to reach arbitrary URLs.
// The only server-side addition is a read-only /dashboard/api/info endpoint
// that reports the real runtime environment shown in the page header.
const path = require("path");
const express = require("express");
const { buildDataSources, explain } = require("./rules-summary.js");

const STATIC_DIR = path.join(__dirname, "public", "dashboard");
const startedAt = new Date().toISOString();

// Strict Content Security Policy: no inline scripts, no third-party hosts,
// network calls only to this origin.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join("; ");

function securityHeaders(req, res, next) {
  res.set({
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY"
  });
  next();
}

// Facts about where this process runs. Render sets RENDER=true and the
// RENDER_GIT_* variables on every deploy; elsewhere we report "Local".
function runtimeInfo() {
  const onRender = process.env.RENDER === "true";
  const commit = process.env.RENDER_GIT_COMMIT;
  return {
    service: "Deal Desk mock agents",
    environment: onRender ? "Render Cloud" : "Local",
    runtime: `Node.js ${process.version}`,
    gitBranch: process.env.RENDER_GIT_BRANCH || null,
    gitCommit: commit ? commit.slice(0, 7) : null,
    startedAt,
    uptimeSeconds: Math.round(process.uptime()),
    serverTime: new Date().toISOString()
  };
}

function mountDashboard(app) {
  const router = express.Router();
  router.use(securityHeaders);

  router.get("/api/info", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(runtimeInfo());
  });

  // Data Sources & Business Rules tab: sanitized summary, and one-decision explanations
  router.get("/api/data-sources", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(buildDataSources());
  });

  router.get("/api/explain", (req, res) => {
    res.set("Cache-Control", "no-store");
    const result = explain(req.query);
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(result);
  });

  // /dashboard and /dashboard/ both serve the page (no redirect needed)
  router.get("/", (req, res) => {
    res.set("Cache-Control", "no-cache");
    res.sendFile(path.join(STATIC_DIR, "index.html"));
  });

  // CSS / JS assets; "no-cache" makes browsers revalidate so a new deploy shows up at once
  router.use(express.static(STATIC_DIR, {
    index: false,
    setHeaders: res => res.set("Cache-Control", "no-cache")
  }));

  app.use("/dashboard", router);
}

module.exports = { mountDashboard, runtimeInfo };
