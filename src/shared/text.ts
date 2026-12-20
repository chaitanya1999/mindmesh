// Generic text helpers. src/shared holds code with no MindMesh knowledge; every layer (and the browser bundle) may
// import it, and it imports nothing from the project.

// "AccountHelper", "Account Helper" and "account-helper" all become "account_helper".
export function toSnakeCase(value: unknown): string {
	return String(value ?? "")
		.trim()
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
}
