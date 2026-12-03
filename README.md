# Reddit Sentiment Analyzer

A dependency-free Chrome Manifest V3 extension that adds sentiment labels to Reddit posts. On a discussion page, it shows separate Post Sentiment and Comment Sentiment lines below the original post body. Local mode uses an English word and emoji scorer entirely in the browser. Optional Jev AI mode sends selected text through a backend running on your Windows computer to TypeSafe. Local comment analysis considers up to 60 loaded, visible comments.

## Files and architecture

- `manifest.json`: MV3 configuration for Reddit pages, storage, and the loopback backend host.
- `sentiment.js`: small, explainable English word and emoji scorer.
- `content.js` and `content.css`: post detection, comment sampling, dynamic updates, and labels.
- `jev-queue.js`: bounded Jev request queue with deduplication and retries.
- `background.js`: sends Jev requests to the fixed local backend URL.
- `server.js`: loopback-only Node backend; keeps the TypeSafe key outside the extension.
- `popup.html`, `popup.css`, and `popup.js`: category legend, enable/disable switch, and local/Jev AI mode choice.
- `tests/sentiment.test.js`: scoring checks using Node's built-in test runner.
- `tests/backend.test.js`: local backend authentication, limits, and Jev response checks.
- `tests/jev-queue.test.js`: feed queue coverage, including posts beyond the first ten and retries.
- `tests/thread.test.js`: separate thread labels, placement, and comment updates.

Local mode needs no package manager, dependencies, API key, build, or server. Jev AI mode needs Node.js 20.6.0 or newer, a TypeSafe API key, an internet connection, and the local server below. No npm packages are required.

## Running the extension

**Local mode (default)** works immediately. It scores Reddit text in the browser and needs no API key or server.

1. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
2. Click **Load unpacked** and select this project folder (the folder containing `manifest.json`).
3. Reload any Reddit tabs already open. After editing extension files, click **Reload** for the extension on `chrome://extensions`, then reload Reddit.

**Jev AI mode (optional)** needs Node.js 20.6.0 or newer, an internet connection, and your own TypeSafe API key. To run it on Windows:

1. Copy `.env.example` to `.env` in the project folder. Replace `replace_with_your_own_key` inside the double quotes with your TypeSafe API key. The `.env` file is excluded by `.gitignore`; never commit a real key.
2. Open PowerShell in the project folder and run:

   ```powershell
   node --env-file=.env .\server.js
   ```

3. Keep that PowerShell window open. The backend listens only on `127.0.0.1:8765` and prints a fresh local access token at startup. This token is separate from your TypeSafe API key.
4. Reload the extension in `chrome://extensions` and reload Reddit tabs. In the extension popup, choose **Jev AI**, paste the printed local access token, and click **Save token**. After a server restart, paste its new token.

Switch back to **Local** in the popup at any time. If the server stops or TypeSafe is unavailable, Jev AI labels show a pending or error state; Local mode does not depend on the server.

The TypeSafe API key is read by the local server from `.env` and is never stored in Chrome. The local access token is stored in Chrome's local extension storage and is limited to trusted extension contexts. Stop the server with Ctrl+C. Do not expose port 8765 through a firewall rule, tunnel, or reverse proxy.

## Git commit email

If you make changes in your own copy, set your Git identity before committing. Use your GitHub no-reply address if you want to keep your personal email out of public commit history:

```powershell
git config user.name "YOUR_GITHUB_USERNAME"
git config user.email "YOUR_GITHUB_NOREPLY_EMAIL"
```

These values are examples to replace with your own GitHub details. Git stores the chosen name and email in each new commit.

## Tests

From PowerShell in the project folder:

```powershell
node --test .\tests\sentiment.test.js .\tests\backend.test.js .\tests\jev-queue.test.js .\tests\thread.test.js
```

## Jev AI request handling

- **Text sent:** Up to 500 title characters, 3,000 body characters, and 20 visible comments of 300 characters each per thread.
- **Provider requests:** The backend sends the post title and body separately from the comments. A thread with comments uses two TypeSafe requests; feed posts and threads without loaded comments use one.
- **Queue and retries:** Loaded feed posts enter a queue with at most two extension jobs running at once and at least 500 ms between job starts. Failed requests retry with increasing delays. An invalid local token pauses the queue until a token is saved again; a daily-limit response pauses it until the next UTC day.
- **Cache and daily limit:** The server reuses unchanged results for 10 minutes, including the post result when comments change. It allows up to 300 provider requests or 500,000 submitted characters per UTC day, whichever comes first. Usage is recorded in the ignored `.local-usage.json` file, so restarting the server does not reset the limit.
- **Cost:** TypeSafe bills by input tokens. The character limit bounds requests, but it is not an exact money cap and does not change TypeSafe's own quota. You can limit purchased credits in your TypeSafe account and leave automatic top-ups off.

## Test on Reddit

1. Visit `https://www.reddit.com/` and check that a colored label appears by post titles.
2. Visit a subreddit and a Reddit search result page; scroll and confirm newly loaded posts receive labels.
3. Open a discussion. Under the main post body, check the separate **Post Sentiment** and **Comment Sentiment** lines. If no comments are loaded, the latter says **No comments yet**. Expand or load comments and wait briefly for the comment line to update without changing the post result.
4. Use the toolbar popup to turn analysis off and on; labels should disappear and return without refreshing. Switch between Local and Jev AI when the local server is running.
5. Move between Reddit pages with its in-page navigation and confirm labels still appear.

## Limits

Local mode is an English lexicon estimate, so sarcasm, slang, domain-specific wording, and mixed viewpoints can be misread. A listing page usually exposes only the title and preview body, so its post label may differ from the open thread's Post Sentiment label. Comment Sentiment uses only comments already loaded and visible in the page DOM; collapsed or unavailable comments cannot be included. Reddit may change its markup, which can require selector updates in `content.js`.

Jev AI mode sends selected Reddit text to TypeSafe and requires internet access. The popup defaults to Local mode. Valid Jev choices are displayed with their confidence, including low-confidence choices. If Jev fails or times out, the affected labels show a Jev error and retry as allowed by the queue and daily limits; they never display a local sentiment in Jev AI mode. Badge text and tooltips identify the actual provider.
