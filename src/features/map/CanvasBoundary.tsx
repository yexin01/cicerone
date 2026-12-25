/**
 * A map that cannot start (no WebGL or canvas, a chunk that did not arrive) leaves the list of
 * places in its stead.
 */

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button, Callout } from '../../components/ui/index.ts';

export class CanvasBoundary extends Component<
  { children: ReactNode; fallback: ReactNode; onRetry: () => void },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // Not an error of the traveler's making, but worth a line for whoever looks.
    console.warn('The map could not start.', error, info.componentStack);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="h-full w-full overflow-y-auto p-3 pt-16">
        <Callout
          tone="warning"
          title="The map could not start"
          live
          action={
            <Button size="sm" variant="outline" className="touch-target" onClick={this.props.onRetry}>
              Try again
            </Button>
          }
        >
          Your places are listed here instead.
        </Callout>
        <div className="mt-4">{this.props.fallback}</div>
      </div>
    );
  }
}
