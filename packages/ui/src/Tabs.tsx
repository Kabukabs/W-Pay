"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabOption<T extends string> {
  id: T;
  label: string;
}

/** WAI-ARIA tabs with roving tabindex and Arrow/Home/End keyboard support. */
export function Tabs<T extends string>(props: {
  label: string;
  tabs: Array<TabOption<T>>;
  value: T;
  onChange: (value: T) => void;
  idPrefix: string;
  className?: string;
  tabClassName?: string;
  children: ReactNode;
}): ReactNode {
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % props.tabs.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + props.tabs.length) % props.tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = props.tabs.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const next = props.tabs[nextIndex];
    if (!next) return;
    props.onChange(next.id);
    tabRefs.current[next.id]?.focus();
  }

  return (
    <>
      <div className={props.className ?? "wp-tabs"} role="tablist" aria-label={props.label}>
        {props.tabs.map((tab, index) => (
          <button
            key={tab.id}
            ref={(node) => {
              tabRefs.current[tab.id] = node;
            }}
            id={`${props.idPrefix}-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={props.value === tab.id}
            aria-controls={`${props.idPrefix}-panel-${tab.id}`}
            tabIndex={props.value === tab.id ? 0 : -1}
            className={props.tabClassName ?? "wp-tab"}
            data-active={props.value === tab.id}
            onClick={() => props.onChange(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${props.idPrefix}-panel-${props.value}`}
        aria-labelledby={`${props.idPrefix}-tab-${props.value}`}
        tabIndex={0}
      >
        {props.children}
      </div>
    </>
  );
}
