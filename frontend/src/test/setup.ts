import "@testing-library/jest-dom/vitest";
import { onlineManager } from "@tanstack/react-query";

// Global to the query library: a test that goes offline must not leave the next one there.
afterEach(() => onlineManager.setOnline(true));

// jsdom has no matchMedia; report "light" so ModeToggle can read the OS preference.
window.matchMedia = (query) =>
  ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }) as unknown as MediaQueryList;
