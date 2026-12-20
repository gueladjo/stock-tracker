import { describe, expect, it, vi } from 'vitest';
import { initPwaUpdates } from '@/app/update';

describe('PWA deferred reload updates', () => {
  it('defers window reload after onNeedReload until visibilityState becomes hidden, firing once', () => {
    let onNeedReloadCb: (() => void) | undefined;
    const listeners: Array<() => void> = [];
    let visibilityState: DocumentVisibilityState = 'visible';
    const reload = vi.fn();

    const doc = {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener === 'function') listeners.push(() => listener(new Event('visibilitychange')));
      },
    } as Pick<Document, 'visibilityState' | 'addEventListener'>;

    const register = vi.fn((options?: { onNeedReload?: () => void }) => {
      onNeedReloadCb = options?.onNeedReload;
      return async () => {};
    });

    expect(initPwaUpdates({ register, reload, doc })).toBe(true);
    expect(register).toHaveBeenCalledTimes(1);

    // Hiding before any update is pending must not reload
    visibilityState = 'hidden';
    for (const fn of listeners) fn();
    expect(reload).not.toHaveBeenCalled();

    // Update activates while visible -> still deferred
    visibilityState = 'visible';
    onNeedReloadCb?.();
    for (const fn of listeners) fn();
    expect(reload).not.toHaveBeenCalled();

    // App transitions to hidden -> reloads exactly once
    visibilityState = 'hidden';
    for (const fn of listeners) fn();
    expect(reload).toHaveBeenCalledTimes(1);

    // Subsequent hidden events must not reload again until another update arrives
    for (const fn of listeners) fn();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
