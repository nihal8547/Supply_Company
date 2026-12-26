const set = (value: string, seconds: number) => { document.cookie = `support=${value}; path=/; max-age=${seconds}; samesite=strict${location.protocol === 'https:' ? '; secure' : ''}`; };
/** Opens a company for the platform's support. The cookie only says which one; the server checks every time that the company allows it, and lets nothing be changed. */
export const openSupport = (companyId: string) => { set(companyId, 8 * 3600); location.assign('/dashboard'); };
export const leaveSupport = () => set('', 0);
