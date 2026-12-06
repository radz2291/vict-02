import type { UiDocument } from '@victframework/ui';

/** Assert fixture setup rather than making optional test paths pass silently. */
export function required<T>(value: T, message = 'Expected fixture value'): NonNullable<T> {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}

/** A controlled Promise fixture without depending on the ES2024 lib. */
export function deferred<T>() {
  let settle: { resolve: (value: T) => void; reject: (reason?: unknown) => void } | undefined;
  const promise = new Promise<T>((resolve, reject) => { settle = { resolve, reject }; });
  return { promise, ...required(settle) };
}

export type MutableFixture<T> = { -readonly [K in keyof T]: MutableFixture<T[K]> };

/** Only for freshly cloned, plain authored documents, never installed state. */
export function editableFixture<T extends UiDocument>(fixture: T): MutableFixture<T> {
  return structuredClone(fixture) as MutableFixture<T>;
}

/** Resize invalidation sample with intentionally no box-size measurements. */
export function resizeEntry(target: Element, contentRect: DOMRectReadOnly): ResizeObserverEntry {
  return { target, contentRect, borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] };
}
