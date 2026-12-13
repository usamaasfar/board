/** What a status means: whether its tasks are outstanding or closed. */
export type StatusKind = "backlog" | "todo" | "working" | "completed" | "canceled";

export type Status = { name: string; description: string; kind: StatusKind };

/** A commitment the coding agent tracks across rooms. Rooms refer to it by id; nothing assigns it. */
export type Task = {
  /** `t-3`. Numbers are never reused. */
  id: string;
  title: string;
  description: string;
  status: string;
  /** Epoch ms. */
  createdAt: number;
  updatedAt: number;
};
