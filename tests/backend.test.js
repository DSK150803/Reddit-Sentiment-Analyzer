const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("../server.js");

async function withServer(options, run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rsa-backend-"));
  const server = createServer({
    apiKey: "provider-secret",
    accessToken: "local-secret",
    usageFile: path.join(directory, "usage.json"),
    ...options
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/analyze`;
  try {
    await run(url);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function analyze(url, body, token = "local-secret") {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(body)
  });
}

test("calls TypeSafe with a choice question and returns a validated label", async () => {
  const providerRequests = [];
  await withServer({
    fetchImpl: async (url, options) => {
      providerRequests.push({ url, options });
      const isCommentRequest = "comments" in JSON.parse(options.body).state;
      return new Response(JSON.stringify({
        answers: {
          sentiment: {
            type: "choice",
            choice: isCommentRequest ? "negative" : "positive",
            confidence: isCommentRequest ? 0.8 : 0.86,
            probabilities: isCommentRequest ? { positive: 0.1, negative: 0.8, neutral: 0.1 } :
              { positive: 0.86, negative: 0.04, neutral: 0.10 }
          }
        },
        usage: { input_tokens: 90, output_tokens: 5 }
      }), { status: 200 });
    }
  }, async (url) => {
    const response = await analyze(url, {
      title: "Great update",
      body: "Works well",
      comments: ["I am happy with this update"]
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      post: { label: "Positive", confidence: 0.86 },
      comments: { label: "Negative", confidence: 0.8 },
      usage: { input_tokens: 180, output_tokens: 10 }
    });
  });
  assert.equal(providerRequests.length, 2);
  for (const request of providerRequests) {
    assert.equal(request.url, "https://api.typesafe.ai/v1/systemone");
    assert.equal(request.options.headers.Authorization, "Bearer provider-secret");
  }
  const [postPayload, commentPayload] = providerRequests.map((request) => JSON.parse(request.options.body));
  assert.equal(postPayload.model, "jev-latest");
  assert.deepEqual(postPayload.state, { title: "Great update", body: "Works well" });
  assert.deepEqual(commentPayload.state, { comments: ["I am happy with this update"] });
  assert.equal(postPayload.questions.sentiment.type, "choice");
  assert.equal(commentPayload.questions.sentiment.type, "choice");
  assert.deepEqual(Object.keys(postPayload.questions.sentiment.criteria), ["positive", "negative", "neutral"]);
});

test("rejects missing local token without calling TypeSafe", async () => {
  let called = false;
  await withServer({ fetchImpl: async () => { called = true; } }, async (url) => {
    const response = await analyze(url, { title: "Great" }, "wrong-token");
    assert.equal(response.status, 401);
  });
  assert.equal(called, false);
});

test("enforces a daily request limit", async () => {
  let calls = 0;
  await withServer({
    dailyRequestLimit: 1,
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({
        answers: { sentiment: { type: "choice", choice: "neutral", confidence: 0.9, probabilities: { positive: 0.05, negative: 0.05, neutral: 0.9 } } },
        usage: { input_tokens: 30, output_tokens: 5 }
      }), { status: 200 });
    }
  }, async (url) => {
    assert.equal((await analyze(url, { title: "One" })).status, 200);
    assert.equal((await analyze(url, { title: "Two" })).status, 429);
  });
  assert.equal(calls, 1);
});

test("keeps the daily limit after a server restart", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rsa-persistent-limit-"));
  const usageFile = path.join(directory, "usage.json");
  let calls = 0;
  const options = {
    usageFile,
    dailyRequestLimit: 1,
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({
        answers: { sentiment: { type: "choice", choice: "neutral", confidence: 0.9, probabilities: { positive: 0.05, negative: 0.05, neutral: 0.9 } } },
        usage: { input_tokens: 30, output_tokens: 5 }
      }), { status: 200 });
    }
  };
  try {
    await withServer(options, async (url) => {
      assert.equal((await analyze(url, { title: "First" })).status, 200);
    });
    await withServer(options, async (url) => {
      assert.equal((await analyze(url, { title: "Second" })).status, 429);
    });
    assert.equal(calls, 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("rejects input beyond the daily character allowance", async () => {
  let called = false;
  await withServer({ dailyCharLimit: 10, fetchImpl: async () => { called = true; } }, async (url) => {
    assert.equal((await analyze(url, { title: "A long post title" })).status, 429);
  });
  assert.equal(called, false);
});

test("reuses a recent result without another paid provider call", async () => {
  let calls = 0;
  await withServer({
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({
        answers: { sentiment: { type: "choice", choice: "neutral", confidence: 0.9, probabilities: { positive: 0.05, negative: 0.05, neutral: 0.9 } } },
        usage: { input_tokens: 30, output_tokens: 5 }
      }), { status: 200 });
    }
  }, async (url) => {
    const first = await analyze(url, { title: "Same post" });
    const second = await analyze(url, { title: "Same post" });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), await first.json());
  });
  assert.equal(calls, 1);
});

test("changing comments reuses the post result and analyzes only new comments", async () => {
  const submitted = [];
  await withServer({
    fetchImpl: async (_url, options) => {
      const state = JSON.parse(options.body).state;
      submitted.push(state);
      return new Response(JSON.stringify({
        answers: { sentiment: {
          type: "choice", choice: "neutral", confidence: 0.9,
          probabilities: { positive: 0.05, negative: 0.05, neutral: 0.9 }
        } },
        usage: { input_tokens: 20, output_tokens: 5 }
      }), { status: 200 });
    }
  }, async (url) => {
    assert.equal((await analyze(url, { title: "Post", comments: ["First comment"] })).status, 200);
    assert.equal((await analyze(url, { title: "Post", comments: ["Second comment"] })).status, 200);
  });
  assert.deepEqual(submitted, [
    { title: "Post", body: "" },
    { comments: ["First comment"] },
    { comments: ["Second comment"] }
  ]);
});

test("rejects malformed provider answers", async () => {
  await withServer({
    fetchImpl: async () => new Response(JSON.stringify({
      answers: { sentiment: { type: "choice", choice: "unknown", confidence: 0.9 } }
    }), { status: 200 })
  }, async (url) => {
    const response = await analyze(url, { title: "One" });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: "Jev unavailable" });
  });
});
