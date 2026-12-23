// Generic text helpers. src/shared holds code with no MindMesh knowledge; every layer (and the browser bundle) may
// import it, and it imports nothing from the project.

// The text on one line (whitespace runs become one space), cut to `maxLength` characters with "..." at the end.
export function previewText(value: unknown, maxLength: number): string {
	const text = String(value ?? "").replace(/\s+/g, " ").trim();
	return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}

// "AccountHelper", "Account Helper" and "account-helper" all become "account_helper".
export function toSnakeCase(value: unknown): string {
	return String(value ?? "")
		.trim()
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
}
