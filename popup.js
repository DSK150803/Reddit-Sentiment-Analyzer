const enabledInput = document.getElementById("enabled");
const modeInputs = [...document.querySelectorAll('input[name="analysis-mode"]')];
const jevSettings = document.getElementById("jev-settings");
const tokenInput = document.getElementById("local-token");
const tokenStatus = document.getElementById("token-status");
const saveTokenButton = document.getElementById("save-token");

chrome.storage.sync.get({ enabled: true, analysisMode: "local" }, (settings) => {
  enabledInput.checked = settings.enabled !== false;
  const mode = settings.analysisMode === "jev" ? "jev" : "local";
  modeInputs.find((input) => input.value === mode).checked = true;
  jevSettings.hidden = mode !== "jev";
});

chrome.storage.local.get("localToken", ({ localToken }) => {
  if (localToken) tokenInput.placeholder = "Token saved; paste a new one to replace it";
});

enabledInput.addEventListener("change", () => {
  chrome.storage.sync.set({ enabled: enabledInput.checked });
});

for (const input of modeInputs) {
  input.addEventListener("change", () => {
    if (!input.checked) return;
    jevSettings.hidden = input.value !== "jev";
    chrome.storage.sync.set({ analysisMode: input.value, modeRevision: Date.now() });
  });
}

saveTokenButton.addEventListener("click", async () => {
  const token = tokenInput.value.trim();
  if (!/^[a-f0-9]{48}$/i.test(token)) {
    tokenStatus.textContent = "Paste the 48-character token printed by the local server.";
    return;
  }
  await chrome.storage.local.set({ localToken: token });
  await chrome.storage.sync.set({ analysisMode: "jev", modeRevision: Date.now() });
  tokenInput.value = "";
  tokenInput.placeholder = "Token saved; paste a new one to replace it";
  tokenStatus.textContent = "Token saved. Jev AI mode is ready.";
  jevSettings.hidden = false;
  modeInputs.find((input) => input.value === "jev").checked = true;
});
