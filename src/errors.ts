/**
 * Raised when UserZero itself cannot get a decision — never the application's fault.
 * The runner maps this to INCONCLUSIVE (§10, §21.4).
 *
 * Lives in its own module so the backends in `brains/` can throw it without
 * importing `agent.ts`, which imports them back.
 */
export class AgentUnavailableError extends Error {}

/**
 * Raised when a backend's perception boundary runtime attestation fails
 * (e.g. tools roster mismatch, cwd outside temp dir, non-empty mcp_servers).
 * This is an unrecoverable integrity failure — never retried.
 */
export class ContainmentError extends Error {}

