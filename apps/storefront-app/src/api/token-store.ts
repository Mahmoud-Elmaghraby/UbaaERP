/** Where the session lives. The access token stays in memory; the refresh token goes to secure storage. */
export interface StoredSession {
  accessToken: string;
  refreshToken: string;
}

export interface TokenStore {
  load(): Promise<StoredSession | null>;
  save(session: StoredSession): Promise<void>;
  clear(): Promise<void>;
}

/** For tests and for the first render before secure storage is read. */
export class MemoryTokenStore implements TokenStore {
  private session: StoredSession | null = null;
  async load(): Promise<StoredSession | null> {
    return this.session;
  }
  async save(session: StoredSession): Promise<void> {
    this.session = session;
  }
  async clear(): Promise<void> {
    this.session = null;
  }
}
