export interface RedirectHop {
  url: string;
  status: number;
}

export interface PageContext {
  /**
   * Raw, unresolved rel=canonical href declared on the page this URL
   * ultimately resolves to (after following any redirect chain), if any.
   * May be relative — it is resolved against the terminal URL, the same way
   * a browser resolves a <link rel="canonical"> found on that page.
   */
  relCanonical?: string | null;
  /**
   * Ordered redirect hops observed when fetching this URL. The first hop is
   * the initial request (its `url` equals the raw URL passed to `apply`);
   * the last hop is the terminal response. Omit or leave empty when no
   * redirect occurred.
   */
  redirectChain?: RedirectHop[];
}

export interface Policy {
  id: string;
  version: string;
  apply(raw: string, ctx: PageContext): string;
}
