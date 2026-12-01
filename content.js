(() => {
  "use strict";

  const POST_SELECTOR = 'shreddit-post, article[data-testid="post-container"], [data-testid="post-container"], .Post, .thing.link';
  const COMMENT_SELECTOR = 'shreddit-comment, [data-testid="comment"], .Comment, .thing.comment';
  const BADGE_CLASS = "rsa-sentiment-badge";
  const THREAD_RESULTS_CLASS = "rsa-thread-results";
  const rendered = new WeakMap();
  let enabled = false;
  let analysisMode = "local";
  let modeRevision = 0;
  let scanTimer = 0;
  let lastUrl = location.href;

  function isThreadPage() {
    return /\/comments\/[a-z0-9]+(?:\/|$)/i.test(location.pathname);
  }

  function visible(element) {
    if (!element || element.closest('[hidden], [aria-hidden="true"], .collapsed')) return false;
    return element.getClientRects().length > 0;
  }

  function textOf(element) {
    return (element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  }

  function ownElement(root, selector, disallowedAncestor) {
    for (const candidate of root.querySelectorAll(selector)) {
      if (!disallowedAncestor || candidate.closest(disallowedAncestor) === root || !candidate.closest(disallowedAncestor)) {
        return candidate;
      }
    }
    return null;
  }

  function postTitle(post) {
    const attribute = post.getAttribute("post-title");
    if (attribute) return attribute.trim();
    const element = ownElement(post, 'h1, h3, [data-testid="post-title"], a.title, [slot="title"]', COMMENT_SELECTOR);
    return textOf(element);
  }

  function postBodyElement(post) {
    return ownElement(post, '[slot="text-body"], [data-testid="post-content"], .usertext-body .md, .RichTextJSON-root, .expando .md', COMMENT_SELECTOR);
  }

  function postBody(post) {
    return textOf(postBodyElement(post)).slice(0, 4000);
  }

  function commentText(comment, seenBodies) {
    if (!visible(comment)) return "";
    const body = ownElement(comment, '[slot="comment"], [data-testid="comment-body"], .usertext-body .md, .md', COMMENT_SELECTOR);
    if (!body || !visible(body) || seenBodies.has(body)) return "";
    seenBodies.add(body);
    return textOf(body).slice(0, 1200);
  }

  function collectComments() {
    const comments = [];
    const seenBodies = new Set();
    for (const comment of document.querySelectorAll(COMMENT_SELECTOR)) {
      const text = commentText(comment, seenBodies);
      if (text) comments.push(text);
      if (comments.length >= 60) break;
    }
    return comments;
  }

  function postElements() {
    return [...document.querySelectorAll(POST_SELECTOR)].filter((post) =>
      !post.parentElement?.closest(POST_SELECTOR) && visible(post)
    );
  }

  function badgeAnchor(post) {
    return ownElement(post, 'h1, h3, [data-testid="post-title"], a.title, [slot="title"]', COMMENT_SELECTOR);
  }

  function addOrUpdateBadge(post, result, thread, source, status = "ready", reason = "") {
    let badge = post.querySelector(`.${BADGE_CLASS}`);
    if (!badge) {
      badge = document.createElement("span");
      badge.className = BADGE_CLASS;
      badge.setAttribute("role", "status");
      const titleElement = badgeAnchor(post);
      const anchor = titleElement?.closest('a[href*="/comments/"]') || titleElement;
      if (anchor) anchor.insertAdjacentElement("afterend", badge);
      else post.insertAdjacentElement("afterbegin", badge);
    }

    const label = status === "pending" ? "Pending" : status === "error" ? "Error" : result.label;
    const displayLabel = thread ? `Discussion: ${label}` : label;
    badge.textContent = `${displayLabel} | ${source === "jev" ? "Jev AI" : "Local"}`;
    badge.dataset.sentiment = status === "ready" ? result.label.toLowerCase() : status;
    badge.dataset.source = source;
    badge.classList.toggle("rsa-thread-badge", thread);
    badge.title = status === "pending"
      ? "Source: Jev AI. Waiting for analysis."
      : status === "error"
        ? reason === "auth"
          ? "Source: Jev AI. Local access token is missing or invalid. Save the current token in the popup."
          : reason === "daily-limit"
            ? "Source: Jev AI. Daily request limit reached. Waiting until the next UTC day."
            : "Source: Jev AI. Analysis failed; retrying automatically."
        : source === "jev"
          ? `Source: Jev AI. ${Math.round(result.confidence * 100)}% confidence. Based on selected post and comment text.`
          : thread
            ? `Source: local sentiment engine. Based on this post and ${result.commentsUsed} visible substantive comment${result.commentsUsed === 1 ? "" : "s"}.`
            : "Source: local sentiment engine. Based on the post title and visible body.";
    badge.setAttribute("aria-label", `${displayLabel}. ${badge.title}`);
  }

  function addOrUpdateThreadResults(post, result, source, status = "ready", reason = "", hasComments = false) {
    let container = post.querySelector(`.${THREAD_RESULTS_CLASS}`);
    if (!container) {
      container = document.createElement("div");
      container.className = THREAD_RESULTS_CLASS;
      const anchor = postBodyElement(post) || badgeAnchor(post);
      if (anchor) anchor.insertAdjacentElement("afterend", container);
      else post.insertAdjacentElement("beforeend", container);
    }
    for (const [kind, label] of [["post", "Post Sentiment"], ["comments", "Comment Sentiment"]]) {
      let line = container.querySelector(`[data-kind="${kind}"]`);
      if (!line) {
        line = document.createElement("div");
        line.className = BADGE_CLASS;
        line.dataset.kind = kind;
        line.setAttribute("role", "status");
        container.appendChild(line);
      }
      const value = result?.[kind];
      const missing = kind === "comments" && !hasComments;
      const lineStatus = typeof status === "string" ? status : status[kind];
      const display = missing ? "No comments yet" : lineStatus === "pending" ? "Pending" :
        lineStatus === "error" ? "Error" : value.label;
      line.textContent = `${label}: ${display} | ${source === "jev" ? "Jev AI" : "Local"}`;
      line.dataset.sentiment = missing ? "empty" : lineStatus === "ready" ? value.label.toLowerCase() : lineStatus;
      line.dataset.source = source;
      line.title = missing ? "No visible comments are loaded for this thread." : lineStatus === "pending"
        ? "Source: Jev AI. Waiting for analysis." : lineStatus === "error"
          ? reason === "auth" ? "Source: Jev AI. Save the current local access token in the popup."
            : reason === "daily-limit" ? "Source: Jev AI. Daily request limit reached."
              : "Source: Jev AI. Analysis failed; retrying automatically."
          : source === "jev" ? `Source: Jev AI. ${Math.round(value.confidence * 100)}% confidence. Based only on ${kind === "post" ? "the post title and body" : "visible comments"}.`
            : `Source: local sentiment engine. Based only on ${kind === "post" ? "the post title and body" : `${value.commentsUsed} visible substantive comments`}.`;
      line.setAttribute("aria-label", `${label}: ${display}. ${line.title}`);
    }
  }

  const jevQueue = RedditJevQueue.create({
    request(data) {
      return new Promise((resolve) => {
        let settled = false;
        const timeout = setTimeout(() => finish({ ok: false, reason: "temporary" }), 8000);
        function finish(reply) {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          resolve(reply);
        }
        try {
          chrome.runtime.sendMessage({ type: "analyzeWithJev", data }, (reply) => {
            if (chrome.runtime.lastError) finish({ ok: false, reason: "temporary" });
            else finish(reply || { ok: false, reason: "temporary" });
          });
        } catch {
          finish({ ok: false, reason: "temporary" });
        }
      });
    },
    isCurrent(job) {
      const current = rendered.get(job.key);
      return enabled && analysisMode === "jev" && modeRevision === job.context.revision &&
        location.href === job.context.pageUrl && job.key.isConnected &&
        current?.signature === job.signature && current.thread === job.context.thread &&
        current.badge?.isConnected;
    },
    onSuccess(job, result) {
      const current = rendered.get(job.key);
      current.jevResult = result;
      current.postResult = result.post;
      current.errorReason = null;
      if (job.context.thread) addOrUpdateThreadResults(job.key, result, "jev", "ready", "", job.context.hasComments);
      else addOrUpdateBadge(job.key, result.post, false, "jev");
    },
    onStart(job) {
      const current = rendered.get(job.key);
      current.errorReason = null;
      if (job.context.thread) addOrUpdateThreadResults(job.key,
        { post: current.postResult }, "jev",
        { post: current.postResult ? "ready" : "pending", comments: "pending" }, "", job.context.hasComments);
      else addOrUpdateBadge(job.key, null, false, "jev", "pending");
    },
    onFailure(job, reason) {
      const current = rendered.get(job.key);
      current.errorReason = reason;
      if (job.context.thread) addOrUpdateThreadResults(job.key,
        { post: current.postResult }, "jev",
        { post: current.postResult ? "ready" : "error", comments: "error" }, reason, job.context.hasComments);
      else addOrUpdateBadge(job.key, null, false, "jev", "error", reason);
    }
  });

  function remoteData(title, body, comments) {
    return {
      title: title.slice(0, 500),
      body: body.slice(0, 3000),
      comments: comments.slice(0, 20).map((comment) => comment.slice(0, 300))
    };
  }

  function updatePost(post, signature, title, body, comments, thread, pageUrl) {
    const previous = rendered.get(post);
    const postSignature = JSON.stringify([title, body]);
    const preservedPost = previous?.postSignature === postSignature &&
      previous.mode === analysisMode && previous.pageUrl === pageUrl ? previous.postResult : null;
    let nextPostResult = preservedPost;
    const sameInput = previous?.signature === signature && previous.thread === thread &&
      previous.mode === analysisMode && previous.revision === modeRevision &&
      previous.pageUrl === pageUrl;

    if (!sameInput || !previous.badge?.isConnected) {
      if (thread) {
        post.querySelectorAll(`.${BADGE_CLASS}`).forEach((badge) => {
          if (!badge.closest(`.${THREAD_RESULTS_CLASS}`)) badge.remove();
        });
      } else {
        post.querySelector(`.${THREAD_RESULTS_CLASS}`)?.remove();
      }
      if (analysisMode === "local") {
        const postResult = preservedPost || RedditSentiment.analyzePost({ title, body });
        nextPostResult = postResult;
        if (thread) addOrUpdateThreadResults(post, {
          post: postResult,
          comments: comments.length ? RedditSentiment.analyzeComments(comments) : null
        }, "local", "ready", "", comments.length > 0);
        else addOrUpdateBadge(post, postResult, false, "local");
      } else if (sameInput && previous.jevResult) {
        if (thread) addOrUpdateThreadResults(post, previous.jevResult, "jev", "ready", "", comments.length > 0);
        else addOrUpdateBadge(post, previous.jevResult.post, false, "jev");
      } else if (sameInput && previous.errorReason) {
        if (thread) addOrUpdateThreadResults(post, { post: preservedPost }, "jev",
          { post: preservedPost ? "ready" : "error", comments: "error" }, previous.errorReason, comments.length > 0);
        else addOrUpdateBadge(post, null, false, "jev", "error", previous.errorReason);
      } else {
        if (thread) addOrUpdateThreadResults(post, { post: preservedPost }, "jev",
          { post: preservedPost ? "ready" : "pending", comments: "pending" }, "", comments.length > 0);
        else addOrUpdateBadge(post, null, false, "jev", "pending");
      }
      rendered.set(post, {
        signature, postSignature, postResult: nextPostResult,
        thread, mode: analysisMode, revision: modeRevision, pageUrl,
        badge: post.querySelector(thread ? `.${THREAD_RESULTS_CLASS}` : `.${BADGE_CLASS}`),
        jevResult: sameInput ? previous.jevResult : null,
        errorReason: sameInput ? previous.errorReason : null
      });
    }

    if (analysisMode === "jev" && !rendered.get(post).jevResult) {
      jevQueue.enqueue(post, signature, remoteData(title, body, comments), {
        pageUrl, revision: modeRevision, thread, hasComments: comments.length > 0
      });
    }
  }

  function scan() {
    scanTimer = 0;
    if (!enabled) return;

    const pageUrl = location.href;
    const threadPage = isThreadPage();
    const posts = postElements();
    const mainPost = threadPage ? posts[0] : null;
    const comments = mainPost ? collectComments() : [];

    for (const post of posts) {
      const title = postTitle(post);
      if (!title) continue;
      const body = postBody(post);
      const thread = post === mainPost;
      const relevantComments = thread ? comments : [];
      const signature = JSON.stringify([title, body, relevantComments]);
      updatePost(post, signature, title, body, relevantComments, thread, pageUrl);
    }
    jevQueue.prune();
  }

  function scheduleScan() {
    if (!enabled || scanTimer) return;
    scanTimer = setTimeout(() => {
      if ("requestIdleCallback" in window) requestIdleCallback(scan, { timeout: 700 });
      else scan();
    }, 200);
  }

  function removeBadges() {
    document.querySelectorAll(`.${BADGE_CLASS}`).forEach((badge) => badge.remove());
    document.querySelectorAll(`.${THREAD_RESULTS_CLASS}`).forEach((container) => container.remove());
  }

  const observer = new MutationObserver((mutations) => {
    if (!enabled) return;
    const relevant = mutations.some((mutation) => {
      if (mutation.target.nodeType === Node.ELEMENT_NODE && mutation.target.closest(`.${BADGE_CLASS}`)) return false;
      if (mutation.type === "characterData") return !mutation.target.parentElement?.closest(`.${BADGE_CLASS}`);
      return [...mutation.addedNodes, ...mutation.removedNodes].some((node) =>
        node.nodeType !== Node.ELEMENT_NODE || !node.classList?.contains(BADGE_CLASS)
      );
    });
    if (relevant) scheduleScan();
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });

  chrome.storage.sync.get({ enabled: true, analysisMode: "local", modeRevision: 0 }, (settings) => {
    enabled = settings.enabled !== false;
    analysisMode = settings.analysisMode === "jev" ? "jev" : "local";
    modeRevision = settings.modeRevision || 0;
    if (enabled) scheduleScan();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    if (changes.enabled || changes.analysisMode || changes.modeRevision) jevQueue.clear();
    if (changes.enabled) enabled = changes.enabled.newValue !== false;
    if (changes.analysisMode) analysisMode = changes.analysisMode.newValue === "jev" ? "jev" : "local";
    if (changes.modeRevision) modeRevision = changes.modeRevision.newValue || 0;
    if (!changes.enabled && !changes.analysisMode && !changes.modeRevision) return;
    if (enabled) scheduleScan();
    else removeBadges();
  });

  // Reddit can change routes with history.pushState without a page reload.
  setInterval(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    jevQueue.clear();
    scheduleScan();
  }, 1000);
  window.addEventListener("popstate", () => {
    lastUrl = location.href;
    jevQueue.clear();
    scheduleScan();
  });
})();
