export function handleApi(request: Request): Promise<Response>;
export function getPublicProjectSettings(): Promise<{ swcContract: string; swcListingDate: string }>;
export function runTick(): Promise<{ skipped: true } | { ok: true; errors: string[] }>;
