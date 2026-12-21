import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Short label for the muted fallback hint. */
  label?: string;
  fallback?: ReactNode;
}

interface State { failed: boolean }

/** Isolates parse/render failures per visual block so one bad snippet never breaks the timeline. */
export class BlockErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false };
  static getDerivedStateFromError(): State { return { failed: true }; }
  override componentDidCatch(): void { /* swallow: fallback below is the honest surface */ }
  override render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <div className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 text-xs text-[var(--muted-foreground)]">
        {this.props.label ?? "Could not render this block"}
      </div>
    );
  }
}
