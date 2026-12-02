import { Component, type ErrorInfo, type ReactNode } from "react";
import { Icon } from "../ui";

/**
 * Local error boundary (issue #64).
 *
 * A malformed task payload used to throw inside the drawer and unmount the whole page, so the operator saw a
 * blank screen instead of the agent they were looking at. The drawer is an optional overlay: if it fails, it
 * should fail alone and say so.
 */
export default class DrawerBoundary extends Component<
  { children: ReactNode; onReset?: () => void; label?: string },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep it in the console for the operator's report; the page stays usable.
    console.error("task drawer failed", error, info.componentStack);
  }

  reset = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error) {
      return (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/50" role="presentation">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="drawer-failed-title"
            className="h-full w-full max-w-xl overflow-y-auto border-l border-line bg-bg p-5 shadow-2xl"
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <h2 id="drawer-failed-title" className="text-lg font-semibold text-fg">
                Could not open {this.props.label ?? "task"} details
              </h2>
              <button type="button" className="btn-ghost" onClick={this.reset} aria-label="Close the error panel">
                ✕
              </button>
            </div>
            <div className="flex items-start gap-2 rounded-control border border-danger/35 bg-danger/10 p-3 text-sm text-[#ffc2cc]">
              <Icon name="alert" className="mt-0.5 shrink-0" />
              <div className="space-y-1">
                <p>The task payload did not match the expected shape, so this panel cannot render.</p>
                <p className="font-mono text-[11px] text-dim">{error.message}</p>
                <p className="text-xs text-muted">
                  The page behind still works — close the panel and try again; if it repeats, send the error code above to the owner.
                </p>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
