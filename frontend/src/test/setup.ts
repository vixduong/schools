import "@testing-library/jest-dom/vitest";
import { onlineManager } from "@tanstack/react-query";

// Global to the query library: a test that goes offline must not leave the next one there.
afterEach(() => onlineManager.setOnline(true));

// jsdom lays nothing out: the checkbox measures itself, the content editor the caret.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

// jsdom has no matchMedia; report "light" so ModeToggle can read the OS preference.
window.matchMedia = (query) =>
  ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }) as unknown as MediaQueryList;
