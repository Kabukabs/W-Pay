import { Badge } from "@wpay/ui";
import type { InvariantFlag } from "../lib/operations";

/** Renders invariant counters and highlights every non-zero failure. */
export function InvariantList({ flags }: { flags: InvariantFlag[] }): React.ReactElement {
  return (
    <ul
      className="wp-stack"
      style={{ listStyle: "none", padding: 0, margin: 0, gap: 6 }}
      aria-label="Invariant counters"
    >
      {flags.map((flag) => (
        <li key={flag.key} className="wp-row wp-between">
          <span>{flag.label}</span>
          <Badge tone={flag.failed ? "danger" : "success"}>
            {flag.value}
            {flag.failed ? " — attention required" : ""}
          </Badge>
        </li>
      ))}
    </ul>
  );
}
