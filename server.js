"use strict";
// KURDFX signal backend: TradingView webhook in, GET /api/signal out. No dependencies (Node 18+).
const http = require("http");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 3000;
const API_KEY = process.env.API_KEY || "";               // the app sends this in X-API-Key
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || ""; // TradingView puts this in the message as "secret"
const MAX_AGE_MIN = Number(process.env.MAX_AGE_MIN) > 0 ? Number(process.env.MAX_AGE_MIN) : 30;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "*";
const MAX_BODY = 10 * 1024;

if (!API_KEY || !WEBHOOK_SECRET) {
  console.error("Missing API_KEY or WEBHOOK_SECRET environment variable. Set both and restart.");
  process.exit(1);
}
if (API_KEY === WEBHOOK_SECRET) console.warn("WARNING: API_KEY and WEBHOOK_SECRET should be different.");

let latest = null; // last accepted signal (kept in memory only)

const CORS = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "Content-Type, X-API-Key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Max-Age": "86400"
};
const hash = v => crypto.createHash("sha256").update(String(v)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(hash(a), hash(b));
const num = v => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
function send(res, code, obj) {
  res.writeHead(code, { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}
function readBody(req, res, cb) {
  let size = 0, tooBig = false;
  const chunks = [];
  req.on("data", c => {
    if (tooBig) return;
    size += c.length;
    if (size > MAX_BODY) {
      tooBig = true;
      res.on("finish", () => req.destroy());
      return send(res, 413, { status: "error", error: "payload too large" });
    }
    chunks.push(c);
  });
  req.on("end", () => { if (!tooBig) cb(Buffer.concat(chunks).toString("utf8")); });
}

const server = http.createServer((req, res) => {
  const path = (req.url.split("?")[0].replace(/\/+$/, "")) || "/";

  if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }

  if ((req.method === "GET" || req.method === "HEAD") && (path === "/" || path === "/health")) {
    return send(res, 200, { status: "ok", service: "kurdfx-backend" });
  }

  if (req.method === "GET" && path === "/api/signal") {
    const key = req.headers["x-api-key"];
    if (!key || !safeEqual(key, API_KEY)) return send(res, 401, { status: "error", error: "unauthorized" });
    const age = latest ? Date.now() - latest.receivedAt : Infinity;
    if (!latest || age > MAX_AGE_MIN * 60000) {
      return send(res, 200, {
        status: "ok", signal: "NONE", timeframe: "", entry: null, stop_loss: null,
        tp1: null, tp2: null, tp3: null, reason: "", timestamp: latest ? latest.timestamp : null, stale: !!latest
      });
    }
    const { receivedAt, ...pub } = latest;
    return send(res, 200, { ...pub, age_seconds: Math.floor(age / 1000) });
  }

  if (req.method === "POST" && path === "/webhook") {
    return readBody(req, res, text => {
      let msg;
      try { msg = JSON.parse(text); } catch (e) { return send(res, 400, { status: "error", error: "body must be JSON" }); }
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) return send(res, 400, { status: "error", error: "body must be a JSON object" });
      const secret = msg.secret !== undefined ? msg.secret : req.headers["x-webhook-secret"];
      if (!secret || !safeEqual(secret, WEBHOOK_SECRET)) return send(res, 401, { status: "error", error: "unauthorized" });
      const signal = String(msg.signal || "").trim().toUpperCase();
      if (!["BUY", "SELL", "NONE"].includes(signal)) {
        return send(res, 400, { status: "error", error: "signal must be BUY, SELL or NONE" });
      }
      latest = {
        status: "ok",
        signal,
        timeframe: String(msg.timeframe || "").slice(0, 10),
        entry: num(msg.entry),
        stop_loss: num(msg.stop_loss),
        tp1: num(msg.tp1),
        tp2: num(msg.tp2),
        tp3: num(msg.tp3),
        reason: String(msg.reason || "").slice(0, 300),
        timestamp: new Date().toISOString(),
        receivedAt: Date.now()
      };
      return send(res, 200, { status: "ok" }); // answer fast: TradingView cancels after 3 seconds
    });
  }

  send(res, 404, { status: "error", error: "not found" });
});

server.listen(PORT, () => console.log("KURDFX backend listening on port " + PORT));
