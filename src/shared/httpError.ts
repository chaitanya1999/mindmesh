// An error that carries the HTTP status the API answers with (400 for bad input, 404, 409, 501, ...).
export function httpError(message: string, status: number): Error & { status: number } {
	return Object.assign(new Error(message), { status });
}
