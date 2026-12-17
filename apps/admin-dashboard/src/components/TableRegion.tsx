import type { ReactNode } from "react";

/** Responsive, keyboard-focusable scroll region around every dashboard table. */
export function TableRegion({
  label,
  caption,
  children,
}: {
  label: string;
  caption: string;
  children: ReactNode;
}): React.ReactElement {
  return (
    <div className="wp-table-wrap" role="region" tabIndex={0} aria-label={label}>
      <table className="wp-table">
        <caption className="wp-sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}
