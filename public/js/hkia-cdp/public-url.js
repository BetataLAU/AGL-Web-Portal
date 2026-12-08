// 對外固定位址。CDP 頁面交給 AAHK 的 Callback URL 一律用這個，
// 不跟瀏覽器目前的 host 走（本機開頁也不會變成 localhost）。
export const PUBLIC_ORIGIN = 'https://portal.betata.net';
export const PUBLIC_WEBHOOK_URL = `${PUBLIC_ORIGIN}/api/hkia-cdp/webhook`;
