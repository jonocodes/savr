import { timeoutSignal } from "./timeoutSignal";

describe("timeoutSignal", () => {
  const nativeTimeout = AbortSignal.timeout;

  afterEach(() => {
    AbortSignal.timeout = nativeTimeout;
    jest.useRealTimers();
  });

  it("uses AbortSignal.timeout where the browser has it", () => {
    const signal = new AbortController().signal;
    const spy = jest.fn(() => signal);
    AbortSignal.timeout = spy;

    expect(timeoutSignal(1234)).toBe(signal);
    expect(spy).toHaveBeenCalledWith(1234);
  });

  describe("without AbortSignal.timeout (Safari before 16)", () => {
    beforeEach(() => {
      // @ts-expect-error simulating an older browser
      delete AbortSignal.timeout;
      jest.useFakeTimers();
    });

    it("aborts once the time is up, with a TimeoutError like the native one", () => {
      const signal = timeoutSignal(5000);

      jest.advanceTimersByTime(4999);
      expect(signal.aborted).toBe(false);

      jest.advanceTimersByTime(1);
      expect(signal.aborted).toBe(true);
      expect((signal.reason as DOMException).name).toBe("TimeoutError");
    });
  });
});
