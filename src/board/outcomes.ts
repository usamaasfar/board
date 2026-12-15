/** How a durable task ends. */
export const COMPLETED = { status: "terminal", outcome: { status: "completed", result: null } } as const;
export const ABORTED = { status: "terminal", outcome: { status: "aborted" } } as const;
