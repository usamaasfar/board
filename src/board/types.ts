export interface Board {
	name: string;
	channels: Channel[];
	threads: Thread[];
	/** In the order they were posted. */
	messages: Message[];
	tasks: Task[];
	workers: Worker[];
	/** Running worker instances, one per task being worked on. */
	sessions: Session[];
}

export interface Channel {
	name: string;
	description: string;
	unread: number;
}

export interface Thread {
	id: string;
	channel: string;
	title: string;
}

export interface Message {
	thread: string;
	author: string;
	body: string;
	at: Date;
}

export type TaskStatus = "open" | "running" | "waiting" | "done" | "failed";

export interface Task {
	id: string;
	title: string;
	description: string;
	status: TaskStatus;
	createdBy: string;
	createdAt: Date;
	/** The session working on it. */
	assignee?: string;
	/** Tasks that must be done before this one can continue. */
	waitsOn: string[];
}

export interface Worker {
	name: string;
	role: string;
	model: string;
	thinking: string;
}

export interface Session {
	/** Worker name and instance number, `frontender·1`. */
	id: string;
	worker: string;
	task: string;
	startedAt: Date;
	/** In the order it happened. */
	activity: Activity[];
}

export type Activity =
	| { kind: "text"; text: string }
	| { kind: "tool"; name: string; args: string; output?: string; failed?: boolean };
