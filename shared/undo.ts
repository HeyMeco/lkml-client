/** Steps to go back and forward through. Quick edits of the same kind become one step. */
export class History<T> {
  #past: T[] = [];
  #future: T[] = [];
  #kind: string | null = null;
  #at = 0;

  get canUndo(): boolean {
    return this.#past.length > 0;
  }
  get canRedo(): boolean {
    return this.#future.length > 0;
  }

  /** Call before a change with the state it starts from. A null kind is always its own step. */
  record(before: T, kind: string | null, now = Date.now()): void {
    if (!kind || kind !== this.#kind || now - this.#at > 1000) this.#past.push(before);
    if (this.#past.length > 500) this.#past.shift();
    this.#future = [];
    this.#kind = kind;
    this.#at = now;
  }
  undo(current: T): T | null {
    return this.#move(this.#past, this.#future, current);
  }
  redo(current: T): T | null {
    return this.#move(this.#future, this.#past, current);
  }
  #move(from: T[], to: T[], current: T): T | null {
    const next = from.pop();
    if (next === undefined) return null;
    to.push(current);
    this.#kind = null;
    return next;
  }
}
