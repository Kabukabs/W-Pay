import { describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => {
  const focus = vi.fn();
  const refs: Record<string, { focus: typeof focus }> = {};
  return {
    focus,
    refs,
    states: [] as unknown[],
    setters: [] as Array<ReturnType<typeof vi.fn>>,
    effects: [] as Array<() => void>,
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useId: () => "generated-id",
    useRef: (initial?: unknown) =>
      initial && typeof initial === "object"
        ? { current: mockState.refs }
        : { current: initial },
    useState: (initial: unknown) => {
      const value = mockState.states.length > 0 ? mockState.states.shift() : initial;
      const setter = vi.fn();
      mockState.setters.push(setter);
      return [value, setter];
    },
    useEffect: (effect: () => void) => {
      mockState.effects.push(effect);
    },
  };
});

function withState<T>(states: unknown[], render: () => T): T {
  mockState.states.length = 0;
  mockState.states.push(...states);
  mockState.setters.length = 0;
  mockState.effects.length = 0;
  try {
    return render();
  } finally {
    mockState.states.length = 0;
  }
}

import { createElement } from "react";
import {
  AccountPasswordChange,
  AccountRecovery,
  Alert,
  AssetSummary,
  Badge,
  Brand,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  NotificationInbox,
  PageHeader,
  PaginationControls,
  Select,
  Spinner,
  Stat,
  Tabs,
  Textarea,
  shortAddress,
  statusTone,
} from "./index";

type ElementLike = { props: Record<string, any>; type?: unknown };

function element(value: unknown): ElementLike {
  return value as ElementLike;
}

function findAll(
  value: unknown,
  predicate: (value: ElementLike) => boolean,
  found: ElementLike[] = [],
): ElementLike[] {
  if (Array.isArray(value)) {
    for (const entry of value) findAll(entry, predicate, found);
  } else if (value && typeof value === "object") {
    const current = value as ElementLike;
    if (current.props) {
      if (predicate(current)) found.push(current);
      findAll(current.props.children, predicate, found);
    }
  }
  return found;
}

function textOf(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(textOf).join("");
  if (value && typeof value === "object" && "props" in value) {
    return textOf((value as ElementLike).props?.children);
  }
  return "";
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("Tabs", () => {
  it("wires tab selection and keyboard navigation", () => {
    const onChange = vi.fn();
    const result = Tabs({
      label: "Sections",
      tabs: [
        { id: "one", label: "One" },
        { id: "two", label: "Two" },
      ],
      value: "one",
      onChange,
      idPrefix: "demo",
      className: "custom-tabs",
      tabClassName: "custom-tab",
      children: "Panel body",
    });
    const [tablist, panel] = element(result).props.children as unknown[];
    const tabs = element(tablist).props.children as unknown[];
    const first = element(tabs[0]);
    const second = element(tabs[1]);

    expect(element(tablist).props).toMatchObject({
      role: "tablist",
      "aria-label": "Sections",
      className: "custom-tabs",
    });
    expect(first.props).toMatchObject({
      id: "demo-tab-one",
      "aria-selected": true,
      tabIndex: 0,
      className: "custom-tab",
    });
    expect(second.props["aria-selected"]).toBe(false);
    expect(element(panel).props).toMatchObject({
      role: "tabpanel",
      id: "demo-panel-one",
      "aria-labelledby": "demo-tab-one",
    });

    first.props.ref({ focus: mockState.focus });
    second.props.ref({ focus: mockState.focus });
    first.props.onClick();
    expect(onChange).toHaveBeenCalledWith("one");

    const preventDefault = vi.fn();
    first.props.onKeyDown({ key: "ArrowRight", preventDefault });
    expect(onChange).toHaveBeenLastCalledWith("two");
    expect(mockState.focus).toHaveBeenCalled();
    second.props.onKeyDown({ key: "ArrowLeft", preventDefault });
    expect(onChange).toHaveBeenLastCalledWith("one");
    first.props.onKeyDown({ key: "End", preventDefault });
    expect(onChange).toHaveBeenLastCalledWith("two");
    second.props.onKeyDown({ key: "Home", preventDefault });
    expect(onChange).toHaveBeenLastCalledWith("one");
    first.props.onKeyDown({ key: "Tab", preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(4);
  });
});

describe("shared primitives", () => {
  it("renders button variants and loading state", () => {
    const onClick = vi.fn();
    const loading = element(
      Button({
        children: "Pay",
        variant: "danger",
        small: true,
        loading: true,
        onClick,
        type: "submit",
        title: "Submit payment",
        ariaDescribedBy: "hint",
      }),
    );
    expect(loading.type).toBe("button");
    expect(loading.props).toMatchObject({
      type: "submit",
      className: "wp-btn wp-btn-danger wp-btn-sm",
      disabled: true,
      "aria-busy": true,
      "aria-describedby": "hint",
      title: "Submit payment",
    });
    loading.props.onClick();
    expect(onClick).toHaveBeenCalled();

    const secondary = element(Button({ children: "Cancel", variant: "secondary" }));
    expect(secondary.props.className).toBe("wp-btn wp-btn-secondary");
  });

  it("renders cards, fields, inputs and status surfaces", () => {
    const card = element(Card({ title: "Title", description: "Description", children: "Body" }));
    expect(card.type).toBe("section");
    expect(Array.isArray(card.props.children)).toBe(true);
    expect(card.props.children).toContain("Body");

    const fieldResult = Field({
      label: "Email",
      hint: "We never share it",
      error: "Required",
      children: createElement(Input, {
        value: "",
        onChange: vi.fn(),
        invalid: true,
        describedBy: "existing",
      }),
    });
    const fieldChildren = element(fieldResult).props.children as unknown[];
    const control = element(fieldChildren[1]);
    expect(control.type).toBe(Input);
    expect(control.props).toMatchObject({
      id: "generated-id",
      describedBy: "existing generated-id-hint generated-id-error",
      invalid: true,
    });

    const input = element(Input({ value: "abc", onChange: vi.fn(), type: "email", required: true }));
    expect(input.type).toBe("input");
    input.props.onChange({ target: { value: "next" } });

    const onTextareaChange = vi.fn();
    const textarea = element(Textarea({ value: "note", onChange: onTextareaChange }));
    expect(textarea.props.rows).toBe(3);
    textarea.props.onChange({ target: { value: "updated" } });
    expect(onTextareaChange).toHaveBeenCalledWith("updated");

    const onSelectChange = vi.fn();
    const select = element(
      Select({
        value: "xlm",
        onChange: onSelectChange,
        options: [{ value: "xlm", label: "Stellar" }],
        ariaLabel: "Asset",
      }),
    );
    expect(select.type).toBe("select");
    expect(select.props["aria-label"]).toBe("Asset");
    select.props.onChange({ target: { value: "usdc" } });
    expect(onSelectChange).toHaveBeenCalledWith("usdc");

    const minimalField = Field({ label: "Name", children: "Plain control" });
    const minimalChildren = element(minimalField).props.children as unknown[];
    expect(minimalChildren).toEqual([expect.any(Object), "Plain control", null, null]);

    expect(element(Badge({ children: "Warn", tone: "warning" })).props.className).toBe(
      "wp-badge wp-badge-warning",
    );
    expect(element(Alert({ children: "Oops", tone: "error" })).props).toMatchObject({
      role: "alert",
      "aria-live": "assertive",
    });
    expect(element(EmptyState({ title: "Empty", description: "Nothing yet" })).type).toBe("div");
    expect(element(PageHeader({ title: "Page" })).type).toBe("div");
    expect(element(Spinner()).props.role).toBe("status");
    expect(element(Stat({ label: "Volume", value: "10 XLM", hint: "24h" })).type).toBe("div");
    expect(element(Brand()).props.className).toBe("wp-brand");
  });

  it("formats addresses, asset summaries and status tones", () => {
    expect(shortAddress("G".padEnd(56, "A"))).toBe("GAAAAAAA…AAAAAA");
    expect(shortAddress("short")).toBe("short");
    expect(statusTone("settled")).toBe("success");
    expect(statusTone("pending")).toBe("warning");
    expect(statusTone("failed")).toBe("danger");
    expect(statusTone("other")).toBe("neutral");

    const unknownAsset = element(
      AssetSummary({
        asset: {
          token: "G".padEnd(56, "A"),
          code: null,
          issuer: null,
          network: "testnet",
          verified: false,
          metadataAvailable: false,
        },
      }),
    );
    expect(unknownAsset.type).toBe("span");
    const knownAsset = element(
      AssetSummary({
        asset: {
          token: "G".padEnd(56, "A"),
          code: "USDC",
          issuer: "G".padEnd(56, "B"),
          network: "testnet",
          verified: true,
        },
      }),
    );
    expect(knownAsset.props.title).toBeUndefined();

    const unverifiedAsset = element(
      AssetSummary({
        asset: {
          token: "G".padEnd(56, "A"),
          code: "USDC",
          issuer: null,
          network: "testnet",
          verified: false,
        },
      }),
    );
    expect(unverifiedAsset.props.title).toContain("not verified");

    const unknownWithoutMetadataState = element(
      AssetSummary({
        asset: {
          token: "",
          code: null,
          issuer: null,
          network: "mainnet",
          verified: false,
        },
      }),
    );
    expect(unknownWithoutMetadataState.props.title).toBe(
      "Unverified asset: this token is not in the W-Pay asset registry.",
    );
  });

  it("hides pagination when empty and renders loading states when requested", () => {
    expect(
      PaginationControls({
        itemCount: 0,
        hasMore: false,
        onLoadMore: vi.fn(),
      }),
    ).toBeNull();
    const loading = element(
      PaginationControls({
        itemCount: 2,
        hasMore: true,
        loadingMore: true,
        error: "Failed",
        onLoadMore: vi.fn(),
        onRetry: vi.fn(),
        onRefresh: vi.fn(),
      }),
    );
    expect(loading.props.role).toBe("region");

    const loadingState = element(
      PaginationControls({
        itemCount: 0,
        hasMore: false,
        loading: true,
        onLoadMore: vi.fn(),
      }),
    );
    const loadingStatus = findAll(
      loadingState,
      (node) => node.props.role === "status",
    )[0];
    expect(loadingStatus?.props.children).toBe("Loading…");

    const single = element(
      PaginationControls({
        itemCount: 1,
        hasMore: false,
        endLabel: "That is all",
        onLoadMore: vi.fn(),
      }),
    );
    const singleStatus = findAll(single, (node) => node.props.role === "status")[0];
    expect(singleStatus?.props.children).toBe("Showing 1 item");
    expect(findAll(single, (node) => node.props.children === "That is all")).toHaveLength(1);

    const errorWithoutRetry = element(
      PaginationControls({
        itemCount: 0,
        hasMore: false,
        error: "Boom",
        onLoadMore: vi.fn(),
      }),
    );
    expect(errorWithoutRetry.props.role).toBe("region");
    const retryButton = findAll(errorWithoutRetry, (node) => node.props.children === "Retry");
    expect(retryButton).toHaveLength(0);
  });
});

describe("account recovery and password change", () => {
  const recoveryProps = () => ({
    onRequestPasswordReset: vi.fn().mockResolvedValue(undefined),
    onRequestEmailVerification: vi.fn().mockResolvedValue(undefined),
    onResetPassword: vi.fn().mockResolvedValue(undefined),
    onVerifyEmail: vi.fn().mockResolvedValue(undefined),
  });

  it("renders closed mode and switches into request modes", () => {
    const props = recoveryProps();
    const closed = element(withState([], () => AccountRecovery(props)));
    expect(closed.type).toBe("div");
    const forgot = findAll(closed, (node) => node.props.children === "Forgot password?")[0];
    const resend = findAll(closed, (node) => node.props.children === "Resend verification email")[0];
    forgot?.props.onClick();
    resend?.props.onClick();
    expect(mockState.setters.length).toBeGreaterThan(0);
  });

  it("submits password reset and verification requests", async () => {
    const props = recoveryProps();
    const resetMode = element(
      withState(
        ["request-reset", "owner@example.com", "", "", "", false, "old", null],
        () => AccountRecovery(props),
      ),
    );
    expect(findAll(resetMode, (node) => node.props.tone === "error")).toHaveLength(1);
    const resetForm = findAll(resetMode, (node) => node.type === "form")[0];
    await resetForm?.props.onSubmit({ preventDefault: vi.fn() });
    await flush();
    expect(props.onRequestPasswordReset).toHaveBeenCalledWith("owner@example.com");

    const verifyMode = element(
      withState(
        ["request-verification", "owner@example.com", "", "", "", false, null, "sent"],
        () => AccountRecovery(props),
      ),
    );
    expect(findAll(verifyMode, (node) => node.props.tone === "success")).toHaveLength(1);
    const verifyForm = findAll(verifyMode, (node) => node.type === "form")[0];
    await verifyForm?.props.onSubmit({ preventDefault: vi.fn() });
    await flush();
    expect(props.onRequestEmailVerification).toHaveBeenCalledWith("owner@example.com");

    const failingProps = recoveryProps();
    failingProps.onRequestPasswordReset.mockRejectedValue(new Error("rate limited"));
    const failing = element(
      withState(
        ["request-reset", "owner@example.com", "", "", "", false, null, null],
        () => AccountRecovery(failingProps),
      ),
    );
    const failingForm = findAll(failing, (node) => node.type === "form")[0];
    await failingForm?.props.onSubmit({ preventDefault: vi.fn() });
    await flush();
    expect(failingProps.onRequestPasswordReset).toHaveBeenCalled();
  });

  it("validates and submits password resets", async () => {
    const props = recoveryProps();
    const mismatch = element(
      withState(
        ["reset", "", "reset-token", "new-password", "different-password", false, null, null],
        () => AccountRecovery(props),
      ),
    );
    const mismatchForm = findAll(mismatch, (node) => node.type === "form")[0];
    await mismatchForm?.props.onSubmit({ preventDefault: vi.fn() });
    expect(props.onResetPassword).not.toHaveBeenCalled();
    expect(mockState.setters.length).toBeGreaterThan(0);

    const matching = element(
      withState(
        ["reset", "", "reset-token", "new-password", "new-password", false, null, null],
        () => AccountRecovery(props),
      ),
    );
    const matchingForm = findAll(matching, (node) => node.type === "form")[0];
    await matchingForm?.props.onSubmit({ preventDefault: vi.fn() });
    await flush();
    expect(props.onResetPassword).toHaveBeenCalledWith("reset-token", "new-password");

    const failingProps = recoveryProps();
    failingProps.onResetPassword.mockRejectedValue(new Error("expired token"));
    const failing = element(
      withState(
        ["reset", "", "reset-token", "new-password", "new-password", false, null, null],
        () => AccountRecovery(failingProps),
      ),
    );
    const failingForm = findAll(failing, (node) => node.type === "form")[0];
    await failingForm?.props.onSubmit({ preventDefault: vi.fn() });
    await flush();
    expect(failingProps.onResetPassword).toHaveBeenCalled();
  });

  it("changes passwords with confirmation and reports failures", async () => {
    const onChangePassword = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    const rendered = element(
      withState(
        ["current", "new-password", "new-password", false, null],
        () => AccountPasswordChange({ onChangePassword, onCancel }),
      ),
    );
    const form = findAll(rendered, (node) => node.type === "form")[0];
    await form?.props.onSubmit({ preventDefault: vi.fn() });
    await flush();
    expect(onChangePassword).toHaveBeenCalledWith("current", "new-password");

    const cancel = findAll(rendered, (node) => node.props.children === "Cancel")[0];
    cancel?.props.onClick();
    expect(onCancel).toHaveBeenCalled();

    const mismatch = element(
      withState(
        ["current", "new-password", "different", false, null],
        () => AccountPasswordChange({ onChangePassword, onCancel }),
      ),
    );
    const mismatchForm = findAll(mismatch, (node) => node.type === "form")[0];
    await mismatchForm?.props.onSubmit({ preventDefault: vi.fn() });
    expect(onChangePassword).toHaveBeenCalledTimes(1);

    const failingChange = vi.fn().mockRejectedValue(new Error("wrong password"));
    const failing = element(
      withState(
        ["current", "new-password", "new-password", false, "existing error"],
        () => AccountPasswordChange({ onChangePassword: failingChange, onCancel }),
      ),
    );
    expect(findAll(failing, (node) => node.props.tone === "error")).toHaveLength(1);
    const failingForm = findAll(failing, (node) => node.type === "form")[0];
    await failingForm?.props.onSubmit({ preventDefault: vi.fn() });
    await flush();
    expect(failingChange).toHaveBeenCalled();
  });
});

describe("NotificationInbox", () => {
  const inboxProps = () => ({
    items: [],
    hasMore: false,
    onLoadMore: vi.fn(),
    onRetry: vi.fn(),
    onRefresh: vi.fn(),
    onMarkRead: vi.fn(),
    onMarkAllRead: vi.fn(),
  });

  it("renders loading, empty, and error states", () => {
    const loading = element(NotificationInbox({ ...inboxProps(), loading: true }));
    expect(findAll(loading, (node) => node.props.children === "Loading notifications…")).toHaveLength(1);

    const empty = element(
      NotificationInbox({
        ...inboxProps(),
        emptyTitle: "All caught up",
        emptyDescription: "Nothing to see",
      }),
    );
    expect(findAll(empty, (node) => node.props.title === "All caught up")).toHaveLength(1);
    expect(findAll(empty, (node) => node.props.description === "Nothing to see")).toHaveLength(1);

    const defaultEmpty = element(NotificationInbox(inboxProps()));
    expect(findAll(defaultEmpty, (node) => node.props.title === "No notifications yet")).toHaveLength(1);

    const error = element(
      NotificationInbox({ ...inboxProps(), error: "Could not load" }),
    );
    const retryButtons = findAll(error, (node) => node.props.children === "Retry");
    expect(retryButtons).toHaveLength(1);
    retryButtons[0]?.props.onClick();

    const errorWithProps = element(
      NotificationInbox({
        ...inboxProps(),
        error: "Could not load",
        actionError: "Action failed",
        notice: "Saved",
        onRetry: vi.fn(),
      }),
    );
    expect(findAll(errorWithProps, (node) => node.props.children === "Action failed")).toHaveLength(1);
    expect(findAll(errorWithProps, (node) => node.props.children === "Saved")).toHaveLength(1);
  });

  it("renders notification items, metadata, and pagination", () => {
    const props = inboxProps();
    const items = [
      {
        id: "n1",
        type: "payment.settled",
        title: "Payment settled",
        body: "Your payment settled.",
        readAt: null,
        entityType: "Payment",
        entityId: "p1",
        metadata: { amount: "100" },
        createdAt: "2026-12-18T00:00:00.000Z",
      },
      {
        id: "n2",
        type: "refund.approved",
        title: "Refund approved",
        body: "Your refund was approved.",
        readAt: "2026-12-18T01:00:00.000Z",
        metadata: "raw-note",
        createdAt: "2026-12-18T01:00:00.000Z",
      },
    ];
    const rendered = element(
      NotificationInbox({
        ...props,
        items,
        hasMore: true,
        loadingMore: true,
        error: "Load more failed",
        markingId: "n1",
        markingAll: false,
        title: "Inbox",
        description: "Custom description",
      }),
    );
    expect(findAll(rendered, (node) => node.props.title === "Inbox")).toHaveLength(1);
    expect(findAll(rendered, (node) => node.props.description === "Custom description")).toHaveLength(1);
    expect(findAll(rendered, (node) => textOf(node.props.children) === "1 unread").length).toBeGreaterThan(0);
    expect(
      findAll(rendered, (node) => node.props["data-notification-id"] === "n1"),
    ).toHaveLength(1);
    expect(
      findAll(rendered, (node) => node.props["data-notification-id"] === "n2"),
    ).toHaveLength(1);
    expect(
      findAll(rendered, (node) => node.props["aria-label"] === "Payment settled, unread"),
    ).toHaveLength(1);
    expect(
      findAll(rendered, (node) => node.props["aria-label"] === "Refund approved, read"),
    ).toHaveLength(1);
    expect(findAll(rendered, (node) => node.props.children === "Mark read")).toHaveLength(1);
    expect(findAll(rendered, (node) => textOf(node.props.children) === "Showing 2 notifications").length).toBeGreaterThan(0);
    expect(
      findAll(rendered, (node) => node.props.endLabel === "All notifications loaded"),
    ).toHaveLength(1);

    const markAll = findAll(rendered, (node) => node.props.children === "Mark all read")[0];
    markAll?.props.onClick();
    expect(props.onMarkAllRead).toHaveBeenCalled();

    const singleRead = element(
      NotificationInbox({
        ...props,
        items: [
          {
            id: "n3",
            type: "invoice.paid",
            title: "Invoice paid",
            body: "Paid",
            readAt: "2026-12-18T02:00:00.000Z",
            entityId: "inv1",
            metadata: null,
            createdAt: "2026-12-18T02:00:00.000Z",
          },
        ],
        markingAll: true,
        loading: false,
      }),
    );
    expect(
      findAll(singleRead, (node) => textOf(node.props.children) === "Showing 1 notification").length,
    ).toBeGreaterThan(0);
    expect(findAll(singleRead, (node) => textOf(node.props.children) === "0 unread").length).toBeGreaterThan(0);
    const markRead = findAll(singleRead, (node) => node.props.children === "Mark read");
    expect(markRead).toHaveLength(0);
  });
});
