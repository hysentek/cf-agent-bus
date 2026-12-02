import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// React Testing Library does not auto-clean when the globals are off, so unmount between tests.
afterEach(() => cleanup());
