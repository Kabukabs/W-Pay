import {
  SETTINGS_VERSION,
  buildCheckoutLink,
  buildInvoiceApiUrl,
  loadSettings,
  resolveApiBaseUrl,
  resolveCheckoutBaseUrl,
  saveSettings,
} from "./settings.js";
import { ensureHostPermission } from "./permissions.js";
import { buildInvoiceViewModel } from "./invoice-display.js";

const apiInput = /** @type {HTMLInputElement} */ (document.getElementById("api"));
const webInput = /** @type {HTMLInputElement} */ (document.getElementById("web"));
const numberInput = /** @type {HTMLInputElement} */ (document.getElementById("number"));
const lookupButton = /** @type {HTMLButtonElement} */ (document.getElementById("lookup"));
const saveButton = /** @type {HTMLButtonElement} */ (document.getElementById("save"));
const settingsError = /** @type {HTMLElement} */ (document.getElementById("settings-error"));
const settingsStatus = /** @type {HTMLElement} */ (document.getElementById("settings-status"));
const result = /** @type {HTMLElement} */ (document.getElementById("result"));

/** @param {Node | null} node */
function render(node) {
  result.replaceChildren();
  if (node) result.appendChild(node);
}

/**
 * @param {string} text
 * @param {"error" | "ok" | "muted"} className
 */
function message(text, className) {
  const element = document.createElement("div");
  element.className = className;
  element.setAttribute("role", className === "error" ? "alert" : "status");
  element.textContent = text;
  return element;
}

function clearSettingsMessages() {
  settingsError.textContent = "";
  settingsStatus.textContent = "";
}

/**
 * @param {string} text
 * @param {boolean} isError
 */
function showSettingsMessage(text, isError) {
  clearSettingsMessages();
  if (isError) settingsError.textContent = text;
  else settingsStatus.textContent = text;
}

async function persistSettingsFromForm() {
  const saved = await saveSettings(chrome.storage.local, {
    apiUrl: apiInput.value,
    webUrl: webInput.value,
  });
  if (saved.saved) {
    apiInput.value = saved.settings.apiUrl;
    webInput.value = saved.settings.webUrl;
    apiInput.removeAttribute("aria-invalid");
    webInput.removeAttribute("aria-invalid");
    showSettingsMessage("Settings saved.", false);
    return saved;
  }
  apiInput.setAttribute("aria-invalid", saved.errors.apiUrl ? "true" : "false");
  webInput.setAttribute("aria-invalid", saved.errors.webUrl ? "true" : "false");
  showSettingsMessage(
    [saved.errors.apiUrl, saved.errors.webUrl].filter(Boolean).join(" "),
    true,
  );
  return saved;
}

async function loadStoredSettings() {
  const stored = await loadSettings(chrome.storage.local);
  apiInput.value = stored.apiUrl;
  webInput.value = stored.webUrl;
  const pending = await chrome.storage.local.get(["pendingInvoice"]);
  if (typeof pending.pendingInvoice === "string" && pending.pendingInvoice) {
    numberInput.value = pending.pendingInvoice;
    await chrome.storage.local.remove("pendingInvoice");
    await lookup();
  }
}

async function lookup() {
  clearSettingsMessages();
  const resolvedApi = resolveApiBaseUrl(apiInput.value);
  const number = numberInput.value.trim().toUpperCase();
  if (resolvedApi.error) {
    apiInput.setAttribute("aria-invalid", "true");
    render(message(resolvedApi.error, "error"));
    return;
  }
  apiInput.removeAttribute("aria-invalid");
  if (!number) {
    render(message("Enter an invoice number.", "error"));
    return;
  }
  numberInput.value = number;
  lookupButton.disabled = true;
  lookupButton.setAttribute("aria-busy", "true");
  render(message("Looking up…", "muted"));
  try {
    await ensureHostPermission(resolvedApi.url, chrome.permissions);
    apiInput.value = resolvedApi.url;
    await chrome.storage.local.set({ apiUrl: resolvedApi.url, settingsVersion: SETTINGS_VERSION });
    const response = await fetch(buildInvoiceApiUrl(resolvedApi.url, number));
    if (response.status === 404) {
      render(message("Invoice not found. Check the invoice number and API URL.", "error"));
      return;
    }
    if (!response.ok) {
      render(message(`Lookup failed (HTTP ${response.status}).`, "error"));
      return;
    }
    const invoice = await response.json();
    const view = buildInvoiceViewModel(invoice);
    const card = document.createElement("div");
    card.className = "card";

    const merchant = document.createElement("div");
    merchant.className = "merchant";
    const merchantName = document.createElement("strong");
    merchantName.textContent = view.merchantName;
    merchant.appendChild(merchantName);
    if (view.merchantWebsite) {
      const website = document.createElement("a");
      website.className = "muted";
      website.href = view.merchantWebsite;
      website.target = "_blank";
      website.rel = "noreferrer noopener";
      website.textContent = view.merchantWebsite;
      merchant.appendChild(website);
    }
    if (view.merchantDescription) {
      const description = document.createElement("div");
      description.className = "muted";
      description.textContent = view.merchantDescription;
      merchant.appendChild(description);
    }

    const title = document.createElement("div");
    title.className = "muted";
    title.textContent = view.number;
    const amount = document.createElement("div");
    amount.className = "amount";
    amount.textContent = view.amountText;
    const asset = document.createElement("div");
    asset.className = view.verified ? "muted" : "error";
    asset.textContent = `${view.assetSummary} · ${view.verified ? "Verified" : "Unverified"}`;
    const status = document.createElement("div");
    status.className = "muted";
    status.textContent = `Status: ${view.status} · due ${new Date(invoice.dueAt).toLocaleDateString()}`;
    card.append(merchant, title, amount, asset);

    if (view.warning) {
      const warning = document.createElement("div");
      warning.className = "error";
      warning.textContent = view.warning;
      card.appendChild(warning);
    }

    if (view.feeText !== null && view.netText !== null) {
      const breakdown = document.createElement("div");
      breakdown.className = "muted";
      breakdown.textContent = `Fee ${view.feeText} · Merchant receives ${view.netText}`;
      card.appendChild(breakdown);
    }
    card.appendChild(status);

    if (view.status === "OPEN") {
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "secondary";
      copy.textContent = "Copy checkout link";
      const copyStatus = document.createElement("div");
      copyStatus.className = "muted";
      /**
       * @param {string} text
       * @param {boolean} isError
       */
      const setCopyMessage = (text, isError) => {
        copyStatus.className = isError ? "error" : "ok";
        copyStatus.setAttribute("role", isError ? "alert" : "status");
        copyStatus.setAttribute("aria-live", isError ? "assertive" : "polite");
        copyStatus.textContent = text;
      };
      copy.addEventListener("click", async () => {
        const resolvedCheckout = resolveCheckoutBaseUrl(webInput.value);
        if (resolvedCheckout.error) {
          webInput.setAttribute("aria-invalid", "true");
          setCopyMessage(resolvedCheckout.error, true);
          return;
        }
        webInput.removeAttribute("aria-invalid");
        try {
          const link = buildCheckoutLink(resolvedCheckout.url, String(invoice.number));
          await navigator.clipboard.writeText(link);
          webInput.value = resolvedCheckout.url;
          await chrome.storage.local.set({
            webUrl: resolvedCheckout.url,
            settingsVersion: SETTINGS_VERSION,
          });
          copy.textContent = "Copied";
          setCopyMessage("Checkout link copied to clipboard.", false);
        } catch (cause) {
          const detail = cause instanceof Error ? cause.message : String(cause);
          copy.textContent = "Copy failed";
          setCopyMessage(`Could not copy the checkout link: ${detail}`, true);
        }
      });
      card.append(copy, copyStatus);
    }
    render(card);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    render(message(detail, "error"));
  } finally {
    lookupButton.disabled = false;
    lookupButton.removeAttribute("aria-busy");
  }
}

saveButton.addEventListener("click", () => {
  void persistSettingsFromForm();
});
lookupButton.addEventListener("click", () => void lookup());
numberInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") void lookup();
});

void loadStoredSettings();
