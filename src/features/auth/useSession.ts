// Walking-skeleton version: the accounts workstream (U7b) replaces this file and keeps the shape.

export interface Session {
  status: 'loading' | 'signed-out' | 'signed-in';
  user: { id: string; email?: string } | null;
}

const SIGNED_OUT: Session = { status: 'signed-out', user: null };

export function useSession(): Session {
  return SIGNED_OUT;
}
