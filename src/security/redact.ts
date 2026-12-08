// Scrub report metadata as well as diagnostic messages. Process output only
// crosses the reporting boundary as a bounded, redacted excerpt of a failed stage.
export function redact(value: string, keepLines = false) {
	return value
		.replace(keepLines ? /[^\P{Cc}\n]/gu : /\p{Cc}/gu, " ")
		.replace(
			/(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|npm_[A-Za-z0-9]{16,}|AKIA[A-Z0-9]{16}|sk-[A-Za-z0-9_-]{16,})/g,
			"[redacted]",
		)
		.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@")
		.replace(
			/\b(token|password|secret|api[_-]?key)\s*[=:]\s*[^\s,;]+/gi,
			"$1=[redacted]",
		);
}
export function publicMetadata(value: unknown): unknown {
	if (typeof value === "string") return redact(value);
	if (Array.isArray(value)) return value.map(publicMetadata);
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [
				k,
				k === "excerpt" && typeof v === "string"
					? redact(v, true)
					: publicMetadata(v),
			]),
		);
	return value;
}
