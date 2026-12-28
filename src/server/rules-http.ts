/** The rules for the DM page: the index of an edition, and one entry. */
import type { Routes } from './http.ts';
import type { Rules } from './rules.ts';

// Stub: package R. An address that no routes know is answered with 404.
export function createRulesRoutes(_o: { rules: Rules }): Routes {
  return { handle: async () => false };
}
