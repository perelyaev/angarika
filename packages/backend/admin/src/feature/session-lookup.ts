export type SessionLookup =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'expired' }
  | {
      readonly kind: 'valid';
      readonly actorId: string;
      readonly csrfToken: string;
      readonly expiresAt: string;
      readonly tokenHash: string;
      readonly sessionId: string;
    };
