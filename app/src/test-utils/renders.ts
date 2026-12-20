/**
 * Counts how often components render, by name, the way React DevTools does: React reports every commit to
 * a global DevTools hook, and a component that ran in that commit carries the PerformedWork flag.
 *
 * React reads the hook once, when react-dom first loads, so import this module before anything that
 * imports react-dom (make it the test file's first import). Use it in a happy-dom test with `createRoot`.
 */

interface Fiber {
  type: unknown;
  flags: number;
  child: Fiber | null;
  sibling: Fiber | null;
  alternate: Fiber | null;
}

const PERFORMED_WORK = 1;
const counts = new Map<string, number>();

function nameOf(type: unknown): string | null {
  if (typeof type === "function") return (type as { displayName?: string }).displayName ?? type.name;
  // memo() with a custom compare, forwardRef
  const inner = (type as { type?: unknown; render?: unknown } | null)?.type ?? (type as { render?: unknown } | null)?.render;
  return inner ? nameOf(inner) : null;
}

function visit(next: Fiber, prev: Fiber | null) {
  const name = nameOf(next.type);
  if (name && (prev === null || (next.flags & PERFORMED_WORK) !== 0)) counts.set(name, (counts.get(name) ?? 0) + 1);
  // a subtree React did not touch in this commit keeps the same child: its flags are from an older commit
  if (prev !== null && next.child === prev.child) return;
  for (let c = next.child; c; c = c.sibling) visit(c, c.alternate);
}

const g = globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown };
if (g.__REACT_DEVTOOLS_GLOBAL_HOOK__) throw new Error("renders.ts: a React DevTools hook is already installed");
g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber: true,
  isDisabled: false,
  renderers: new Map(),
  inject: () => 1,
  checkDCE: () => undefined,
  onScheduleFiberRoot: () => undefined,
  onCommitFiberUnmount: () => undefined,
  onPostCommitFiberRoot: () => undefined,
  onCommitFiberRoot: (_id: number, root: { current: Fiber }) => visit(root.current, root.current.alternate),
};

/** How many times a component with this name has rendered (mounts included) since the last `resetRenders`. */
export const renders = (name: string): number => counts.get(name) ?? 0;
export const resetRenders = (): void => counts.clear();
