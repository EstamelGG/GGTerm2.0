// Shared heuristics for previews. Never rely on these to expose opaque credentials.
export const sensitiveKey = /password|passwd|cookie|credential|authorization|secret|token|(?:api|private|access)[_-]?key|(?:session|csrf|xsrf)[_-]?id/i
export const sensitiveText = /(?:password|passwd|cookie|authorization|secret|token|api[-_]?key|session[-_]?id)["']?\s*[:=]|\bbearer\s+\S+|-----BEGIN .*PRIVATE KEY|https?:\/\/[^/\s]+:[^/\s]+@/i
