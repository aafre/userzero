/**
 * Raised when UserZero itself cannot get a decision — never the application's fault.
 * The runner maps this to INCONCLUSIVE (§10, §21.4).
 *
 * Lives in its own module so the backends in `brains/` can throw it without
 * importing `agent.ts`, which imports them back.
 */
export class AgentUnavailableError extends Error {}
