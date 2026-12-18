import { afterEach, describe, expect, it, vi } from "vitest";

function createChromeMock({ openPopup = true } = {}) {
  let onInstalled;
  let onContextMenuClicked;
  const removeAll = vi.fn((callback) => callback?.());
  const create = vi.fn();
  const storageSet = vi.fn().mockResolvedValue(undefined);
  const open = vi.fn().mockResolvedValue(undefined);
  const chrome = {
    runtime: {
      onInstalled: {
        addListener: (listener) => {
          onInstalled = listener;
        },
      },
    },
    contextMenus: {
      removeAll,
      create,
      onClicked: {
        addListener: (listener) => {
          onContextMenuClicked = listener;
        },
      },
    },
    storage: {
      local: { set: storageSet },
    },
    action: openPopup ? { openPopup: open } : {},
  };
  return {
    chrome,
    removeAll,
    create,
    storageSet,
    open,
    triggerInstalled: () => onInstalled?.(),
    triggerClicked: (info) => onContextMenuClicked?.(info),
  };
}

async function loadBackground(options) {
  const mock = createChromeMock(options);
  vi.stubGlobal("chrome", mock.chrome);
  vi.resetModules();
  await import("../src/background.js");
  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("extension background service worker", () => {
  it("registers the context-menu lookup item on install", async () => {
    const mock = await loadBackground();
    expect(typeof mock.triggerInstalled).toBe("function");
    expect(typeof mock.triggerClicked).toBe("function");

    mock.triggerInstalled();
    expect(mock.removeAll).toHaveBeenCalledTimes(1);
    expect(mock.create).toHaveBeenCalledWith({
      id: "wpay-lookup",
      title: 'Look up W-Pay invoice "%s"',
      contexts: ["selection"],
    });
  });

  it("hands selected invoice text to the popup and opens it", async () => {
    const mock = await loadBackground();

    await mock.triggerClicked({
      menuItemId: "wpay-lookup",
      selectionText: " inv-202612-a1b2c3d4e5f60718 ",
    });

    expect(mock.storageSet).toHaveBeenCalledWith({
      pendingInvoice: "INV-202612-A1B2C3D4E5F60718",
    });
    expect(mock.open).toHaveBeenCalledTimes(1);
  });

  it("ignores other menu items, empty selections, and a missing openPopup API", async () => {
    const mock = await loadBackground();
    await mock.triggerClicked({ menuItemId: "other", selectionText: "INV-202612-A1B2C3" });
    await mock.triggerClicked({ menuItemId: "wpay-lookup", selectionText: "   " });
    await mock.triggerClicked({ menuItemId: "wpay-lookup" });
    expect(mock.storageSet).not.toHaveBeenCalled();
    expect(mock.open).not.toHaveBeenCalled();

    const fallback = await loadBackground({ openPopup: false });
    await fallback.triggerClicked({
      menuItemId: "wpay-lookup",
      selectionText: "inv-202612-a1b2c3",
    });
    expect(fallback.storageSet).toHaveBeenCalledWith({ pendingInvoice: "INV-202612-A1B2C3" });
  });
});
