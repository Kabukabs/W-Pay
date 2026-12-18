// MV3 background script keeps the context-menu shortcut available and hands the
// selected invoice number to the popup. Settings migration/defaults live in
// settings.js and are loaded by the popup and options pages on open.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "wpay-lookup",
      title: "Look up W-Pay invoice \"%s\"",
      contexts: ["selection"],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  const selection = info.selectionText?.trim();
  if (info.menuItemId !== "wpay-lookup" || !selection) return;
  const number = selection.toUpperCase();
  await chrome.storage.local.set({ pendingInvoice: number });
  await chrome.action.openPopup?.();
});
