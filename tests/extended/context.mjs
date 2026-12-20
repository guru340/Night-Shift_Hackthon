// Bridge the Node test context methods used by the original unit tests.
import { test as register, vi } from 'vitest';
export function test(name, fn) {
  register(name, async ({onTestFinished}) => {
    onTestFinished(() => { vi.restoreAllMocks(); });
    await fn({
      after: onTestFinished,
      mock: {
        method(target, name, implementation) {
          const spy = vi.spyOn(target, name).mockImplementation(implementation);
          return {mock: {restore: () => spy.mockRestore()}};
        }
      }
    });
  });
}
