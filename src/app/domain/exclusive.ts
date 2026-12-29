/**
 * Runs pieces of work one at a time, in the order they were asked for. Work starts straight away when nothing
 * else is running, and a failure does not stop the work behind it. Work must not wait for more work it adds
 * to the same line: that would never finish.
 */
export function createExclusive(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> | null = null;
  return work => {
    const result = last ? last.then(work) : work();
    const settled: Promise<unknown> = result.then(
      () => undefined,
      () => undefined,
    );
    last = settled;
    void settled.then(() => {
      if (last === settled) last = null;
    });
    return result;
  };
}
