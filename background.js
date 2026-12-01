/* Extension-side bridge. The TypeSafe API key never enters the extension. */
"use strict";

const LOCAL_API = "http://127.0.0.1:8765/analyze";

chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  let url;
  try {
    url = new URL(sender.url);
  } catch {
    return false;
  }
  if (message?.type !== "analyzeWithJev" || url.protocol !== "https:" ||
      !["reddit.com", "www.reddit.com", "old.reddit.com", "new.reddit.com"].includes(url.hostname)) {
    return false;
  }

  (async () => {
    const data = message.data;
    if (!data || typeof data.title !== "string" || !data.title.trim() ||
        JSON.stringify(data).length > 16_000) throw new Error("Invalid request");
    const { localToken } = await chrome.storage.local.get("localToken");
    if (!localToken) {
      sendResponse({ ok: false, reason: "auth" });
      return;
    }
    const response = await fetch(LOCAL_API, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${localToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(6500)
    });
    if (!response.ok) {
      const reason = response.status === 401 ? "auth" :
        response.status === 429 ? "daily-limit" : "temporary";
      sendResponse({ ok: false, reason });
      return;
    }
    const result = await response.json();
    const valid = (value) => value && ["Positive", "Negative", "Neutral"].includes(value.label) &&
      typeof value.confidence === "number" && Number.isFinite(value.confidence) &&
      value.confidence >= 0 && value.confidence <= 1;
    if (!valid(result.post) || (data.comments?.length ? !valid(result.comments) : result.comments !== null)) {
      throw new Error("Invalid backend response");
    }
    sendResponse({ ok: true, result: { post: result.post, comments: result.comments } });
  })().catch(() => sendResponse({ ok: false, reason: "temporary" }));
  return true;
});
