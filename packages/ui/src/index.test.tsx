import { describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => {
  const focus = vi.fn();
  const refs: Record<string, { focus: typeof focus }> = {};
  return { focus, refs };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useId: () => "generated-id",
    useRef: () => ({ current: mockState.refs }),
  };
});

import { createElement } from "react";
import {
  Alert,
  AssetSummary,
  Badge,
  Brand,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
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

    const textarea = element(Textarea({ value: "note", onChange: vi.fn() }));
    expect(textarea.props.rows).toBe(3);

    const select = element(
      Select({
        value: "xlm",
        onChange: vi.fn(),
        options: [{ value: "xlm", label: "Stellar" }],
        ariaLabel: "Asset",
      }),
    );
    expect(select.type).toBe("select");
    expect(select.props["aria-label"]).toBe("Asset");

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
  });
});
