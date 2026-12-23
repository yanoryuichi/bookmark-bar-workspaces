// chrome.storage.local のインメモリ実装（値は JSON で複製）。障害注入に対応する。
import type { StoragePort } from '../../src/infrastructure/ports';

type Predicate = (items: Record<string, unknown>) => boolean;

export class FakeStorage implements StoragePort {
  readonly data = new Map<string, string>();
  private failWhen: { pred: Predicate; error: string; once: boolean }[] = [];
  private haltWhen: Predicate[] = [];
  private haltAfter: Predicate[] = [];

  /** データ利用に同意済みの環境 */
  static consented(): FakeStorage {
    const s = new FakeStorage();
    s.data.set(
      'dataUseConsent',
      JSON.stringify({ version: 1, acceptedAt: '2026-12-18T00:00:00Z' }),
    );
    return s;
  }

  async get(keys: string[] | null): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of this.data) {
      if (keys === null || keys.includes(k)) out[k] = JSON.parse(v);
    }
    return out;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const h of this.haltWhen) if (h(items)) await new Promise<never>(() => {});
    for (const f of this.failWhen) {
      if (f.pred(items)) {
        if (f.once) this.failWhen = this.failWhen.filter((x) => x !== f);
        throw new Error(f.error);
      }
    }
    for (const [k, v] of Object.entries(items)) this.data.set(k, JSON.stringify(v));
    for (const h of this.haltAfter) if (h(items)) await new Promise<never>(() => {});
  }

  async remove(keys: string[]): Promise<void> {
    for (const k of keys) this.data.delete(k);
  }

  async keys(): Promise<string[]> {
    return [...this.data.keys()];
  }

  read<T>(key: string): T | undefined {
    const v = this.data.get(key);
    return v === undefined ? undefined : (JSON.parse(v) as T);
  }

  failSet(pred: Predicate, error = 'QUOTA_BYTES quota exceeded', once = false): void {
    this.failWhen.push({ pred, error, once });
  }

  haltSet(pred: Predicate): void {
    this.haltWhen.push(pred);
  }

  /** 書き込みが完了した直後に停止する */
  haltAfterSet(pred: Predicate): void {
    this.haltAfter.push(pred);
  }

  clearFaults(): void {
    this.haltAfter = [];
    this.failWhen = [];
    this.haltWhen = [];
  }
}
