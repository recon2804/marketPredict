export async function api(endpoint, options = {}) {
    const response = await fetch('/api' + endpoint, options);
    if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.error || `Požadavek se nezdařil (HTTP ${response.status}).`);
    }
    return response.json();
}
