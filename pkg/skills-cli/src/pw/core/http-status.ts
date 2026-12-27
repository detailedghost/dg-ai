export class HttpStatusError extends Error {
	constructor(
		message: string,
		readonly status: number,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "HttpStatusError";
	}
}

export const statusOf = (error: unknown): number | undefined => (error instanceof HttpStatusError ? error.status : undefined);
