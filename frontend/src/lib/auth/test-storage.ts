/** A Storage stand-in for tests that run in Node without a browser. */
export class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
}

/** Installs fresh localStorage and sessionStorage on a fake window. */
export function installFakeWindow(): { local: MemoryStorage; session: MemoryStorage } {
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  (globalThis as { window?: unknown }).window = { localStorage: local, sessionStorage: session };
  return { local, session };
}

export function removeFakeWindow(): void {
  delete (globalThis as { window?: unknown }).window;
}
