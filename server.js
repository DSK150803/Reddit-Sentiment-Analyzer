/* Local-only bridge between the extension and TypeSafe. Requires Node 20+. */
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const API_URL = "https://api.typesafe.ai/v1/systemone";
const MAX_BODY_BYTES = 16_384;
const DEFAULT_DAILY_REQUEST_LIMIT = 300;
const DEFAULT_DAILY_CHAR_LIMIT = 500_000;

function send(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(JSON.stringify(data));
}

function authorized(header, token) {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

async function readJson(req) {
  if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    throw new Error("Expected JSON");
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function cleanInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      typeof input.title !== "string" || !input.title.trim() ||
      (input.body !== undefined && typeof input.body !== "string") ||
      (input.comments !== undefined && (!Array.isArray(input.comments) || input.comments.some((value) => typeof value !== "string")))) {
    throw new Error("Invalid analysis input");
  }
  return {
    title: input.title.trim().slice(0, 500),
    body: (input.body || "").trim().slice(0, 3000),
    comments: (input.comments || []).slice(0, 20).map((value) => value.trim().slice(0, 300)).filter(Boolean)
  };
}

function usageForToday(file) {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved.date === today && Number.isSafeInteger(saved.requests) && Number.isSafeInteger(saved.chars)) return saved;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return { date: today, requests: 0, chars: 0, inputTokens: 0 };
}

function writeUsage(file, usage) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(usage), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function validAnswer(data) {
  const answer = data?.answers?.sentiment;
  const choices = ["positive", "negative", "neutral"];
  if (answer?.type !== "choice" || !choices.includes(answer.choice) ||
      typeof answer.confidence !== "number" || !Number.isFinite(answer.confidence) ||
      answer.confidence < 0 || answer.confidence > 1 ||
      !answer.probabilities || choices.some((choice) =>
        typeof answer.probabilities[choice] !== "number" ||
        !Number.isFinite(answer.probabilities[choice]) ||
        answer.probabilities[choice] < 0 || answer.probabilities[choice] > 1)) return false;
  return true;
}

function sentimentResult(answer) {
  return {
    label: answer.choice[0].toUpperCase() + answer.choice.slice(1),
    confidence: answer.confidence
  };
}

function createServer({
  apiKey,
  accessToken,
  fetchImpl = fetch,
  usageFile = path.join(__dirname, ".local-usage.json"),
  dailyRequestLimit = DEFAULT_DAILY_REQUEST_LIMIT,
  dailyCharLimit = DEFAULT_DAILY_CHAR_LIMIT
} = {}) {
  if (!apiKey || !accessToken) throw new Error("API key and local access token are required");
  const cache = new Map();
  const postCache = new Map();
  return http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/analyze") {
      send(res, 404, { error: "Not found" });
      return;
    }
    if (!authorized(req.headers.authorization, accessToken)) {
      send(res, 401, { error: "Unauthorized" });
      return;
    }

    let state;
    try {
      state = cleanInput(await readJson(req));
    } catch {
      send(res, 400, { error: "Invalid request" });
      return;
    }

    const postState = { title: state.title, body: state.body };
    const commentState = { comments: state.comments };
    const postKey = crypto.createHash("sha256").update(JSON.stringify(postState)).digest("hex");
    const cachedPost = postCache.get(postKey);
    const reusablePost = cachedPost?.expires > Date.now() ? cachedPost.data : null;
    const characters = (reusablePost ? 0 : JSON.stringify(postState).length) +
      (state.comments.length ? JSON.stringify(commentState).length : 0);
    const requests = (reusablePost ? 0 : 1) + (state.comments.length ? 1 : 0);
    const cacheKey = crypto.createHash("sha256").update(JSON.stringify(state)).digest("hex");
    const cached = cache.get(cacheKey);
    if (cached && cached.expires > Date.now()) {
      send(res, 200, cached.result);
      return;
    }
    let usage;
    try {
      usage = usageForToday(usageFile);
      if (usage.requests + requests > dailyRequestLimit || usage.chars + characters > dailyCharLimit) {
        send(res, 429, { error: "Daily Jev limit reached" });
        return;
      }
      usage.requests += requests;
      usage.chars += characters;
      writeUsage(usageFile, usage);
    } catch {
      send(res, 503, { error: "Local usage tracking unavailable" });
      return;
    }

    try {
      async function ask(input, instructions) {
        const response = await fetchImpl(API_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: "jev-latest",
            state: input,
            questions: { sentiment: {
              type: "choice",
              instructions,
              criteria: {
                positive: "Overall favorable, hopeful, appreciative, or upbeat",
                negative: "Overall critical, unhappy, fearful, or hostile",
                neutral: "Mixed, factual, unclear, or neither positive nor negative"
              }
            } }
          }),
          signal: AbortSignal.timeout(5000)
        });
        if (!response.ok) throw new Error("Provider error");
        const data = await response.json();
        if (!validAnswer(data)) throw new Error("Invalid provider answer");
        return data;
      }
      const [postData, commentData] = await Promise.all([
        reusablePost || ask(postState, "Classify the sentiment of this Reddit post title and body. Treat mixed or unclear tone as neutral."),
        state.comments.length ? ask(commentState,
          "Classify the overall sentiment of these Reddit comments. Treat mixed or unclear tone as neutral.") : null
      ]);
      if (!reusablePost) {
        postCache.set(postKey, { data: postData, expires: Date.now() + 10 * 60_000 });
        if (postCache.size > 200) postCache.delete(postCache.keys().next().value);
      }
      const providerUsage = {
        input_tokens: (reusablePost ? 0 : postData.usage?.input_tokens || 0) + (commentData?.usage?.input_tokens || 0),
        output_tokens: (reusablePost ? 0 : postData.usage?.output_tokens || 0) + (commentData?.usage?.output_tokens || 0)
      };
      if (Number.isSafeInteger(providerUsage.input_tokens) && providerUsage.input_tokens >= 0) {
        const latestUsage = usageForToday(usageFile);
        latestUsage.inputTokens += providerUsage.input_tokens;
        writeUsage(usageFile, latestUsage);
      }
      const result = {
        post: sentimentResult(postData.answers.sentiment),
        comments: commentData ? sentimentResult(commentData.answers.sentiment) : null,
        usage: providerUsage
      };
      cache.set(cacheKey, { result, expires: Date.now() + 10 * 60_000 });
      if (cache.size > 200) cache.delete(cache.keys().next().value);
      send(res, 200, result);
    } catch {
      send(res, 502, { error: "Jev unavailable" });
    }
  });
}

if (require.main === module) {
  const apiKey = process.env.TYPESAFE_API_KEY;
  if (!apiKey) {
    console.error("Set TYPESAFE_API_KEY before starting the local server.");
    process.exitCode = 1;
  } else {
    const accessToken = crypto.randomBytes(24).toString("hex");
    const server = createServer({ apiKey, accessToken });
    server.listen(8765, "127.0.0.1", () => {
      console.log("Jev backend listening on http://127.0.0.1:8765");
      console.log(`Local access token (paste into the extension popup): ${accessToken}`);
      console.log(`Daily limits: ${DEFAULT_DAILY_REQUEST_LIMIT} requests and ${DEFAULT_DAILY_CHAR_LIMIT.toLocaleString("en-US")} input characters. Press Ctrl+C to stop.`);
    });
  }
}

module.exports = { createServer };
