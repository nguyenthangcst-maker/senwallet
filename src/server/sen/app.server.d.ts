export function handleApi(request: Request): Promise<Response>;
export function runTick(): Promise<{ skipped: true } | { ok: true; errors: string[] }>;
