#!/usr/bin/env node
/**
 * Local stand-in for the Python face-recognition service, used only by the
 * isolated task-ticket test stack (FACE_SERVICE_URL of the staff test server
 * points here). It answers the three routes the staff app proxies:
 *
 *   POST /detect  → a face box for any frame (nobody is identified)
 *   POST /embed   → a fixed embedding (enrolment)
 *   POST /verify  → the member configured through /_config, or no match
 *
 * Tests steer it with:
 *
 *   POST /_config  { "matchUserId": 12 | null, "faceFound": true }
 *   GET  /state    → { calls: { detect, embed, verify }, lastConfig }
 *   POST /_reset   → matchUserId null, counters to zero
 *
 * It holds no data of its own and never touches the network.
 */
import { createServer } from "node:http";

const PORT = Number(process.env.PORT || 59998);
const EMBEDDING = Array.from({ length: 8 }, (_, i) => Number((0.1 * (i + 1)).toFixed(4)));

const state = {
  matchUserId: null,
  faceFound: true,
  calls: { detect: 0, embed: 0, verify: 0 },
};

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
    "Access-Control-Allow-Origin": "*",
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", () => resolve(Buffer.alloc(0)));
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  // Every request body is consumed before answering, so the client's
  // upload never breaks off mid-request.
  const body = await readBody(req);

  if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/state")) {
    return send(res, 200, { ok: true, ...state });
  }
  if (req.method === "POST" && url.pathname === "/_config") {
    try {
      const parsed = JSON.parse(body.toString("utf8") || "{}");
      if ("matchUserId" in parsed) {
        state.matchUserId = Number.isInteger(parsed.matchUserId) && parsed.matchUserId > 0 ? parsed.matchUserId : null;
      }
      if ("faceFound" in parsed) state.faceFound = Boolean(parsed.faceFound);
    } catch {
      return send(res, 400, { error: "Invalid JSON." });
    }
    return send(res, 200, { ok: true, ...state });
  }
  if (req.method === "POST" && url.pathname === "/_reset") {
    state.matchUserId = null;
    state.faceFound = true;
    state.calls = { detect: 0, embed: 0, verify: 0 };
    return send(res, 200, { ok: true, ...state });
  }

  if (req.method === "POST" && url.pathname === "/detect") {
    state.calls.detect += 1;
    if (!state.faceFound) return send(res, 200, { faceFound: false });
    return send(res, 200, { faceFound: true, face: { x: 120, y: 90, w: 150, h: 180, score: 0.97 } });
  }
  if (req.method === "POST" && url.pathname === "/embed") {
    state.calls.embed += 1;
    if (!state.faceFound) return send(res, 200, { faceFound: false });
    return send(res, 200, { faceFound: true, embedding: EMBEDDING });
  }
  if (req.method === "POST" && url.pathname === "/verify") {
    state.calls.verify += 1;
    if (!state.faceFound || state.matchUserId == null) {
      return send(res, 200, {
        faceFound: state.faceFound,
        matched: false,
        similarity: 0.31,
        threshold: 0.6,
      });
    }
    return send(res, 200, {
      faceFound: true,
      matched: true,
      userId: state.matchUserId,
      name: "stand-in",
      similarity: 0.92,
      threshold: 0.6,
    });
  }
  return send(res, 404, { error: "Not found." });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`face stand-in listening on ${PORT}`);
});
