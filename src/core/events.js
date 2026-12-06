// Tiny event bus. `on` returns an unsubscribe function.
export class EventBus {
  constructor() {
    this._map = new Map();
  }

  /** @returns {() => void} off() */
  on(name, fn) {
    let set = this._map.get(name);
    if (!set) this._map.set(name, (set = new Set()));
    set.add(fn);
    return () => this.off(name, fn);
  }

  once(name, fn) {
    const off = this.on(name, (p) => {
      off();
      fn(p);
    });
    return off;
  }

  off(name, fn) {
    const set = this._map.get(name);
    if (set) set.delete(fn);
  }

  emit(name, payload) {
    const set = this._map.get(name);
    if (!set || set.size === 0) return;
    // copy so handlers may unsubscribe while iterating
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch (e) {
        console.error(`[events] handler for "${name}" failed`, e);
      }
    }
  }

  clear() {
    this._map.clear();
  }
}

export function createEventBus() {
  return new EventBus();
}
