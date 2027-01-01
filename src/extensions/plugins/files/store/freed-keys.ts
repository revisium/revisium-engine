import sql from 'sql-template-tag';
import type { Q } from '../../../contract.ts';

export class FreedKeys {
  constructor(private readonly q: Q) {}

  async list(): Promise<string[]> {
    const { rows } = await this.q.query(sql`select key from files_freed order by key`);
    return rows.map((r) => r.key);
  }

  async has(key: string): Promise<boolean> {
    const keys = [key];
    const { rows } = await this.q.query(sql`select key from files_freed where key = any(${keys})`);
    return rows.length > 0;
  }

  async forget(keys: string[]): Promise<void> {
    await this.q.query(sql`delete from files_freed where key = any(${keys})`);
  }
}
