import { Component, type ReactNode } from 'react';

export interface ErrorFallbackProps {
  error: unknown;
  reset: () => void;
}

interface Props {
  children: ReactNode;
  fallback: (props: ErrorFallbackProps) => ReactNode;
  /** A change of this value clears the error (e.g. the route). */
  resetKey?: string;
}

interface State {
  caught: { error: unknown } | null;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { caught: null };

  static getDerivedStateFromError(error: unknown): State {
    return { caught: { error } };
  }

  override componentDidUpdate(previous: Props): void {
    if (this.state.caught && previous.resetKey !== this.props.resetKey) this.reset();
  }

  reset = () => this.setState({ caught: null });

  override render(): ReactNode {
    const { caught } = this.state;
    return caught ? this.props.fallback({ error: caught.error, reset: this.reset }) : this.props.children;
  }
}
