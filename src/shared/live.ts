/**
 * Tells open dashboards that the saved database changed. A BroadcastChannel
 * reaches every page of the extension and, unlike runtime.sendMessage, does
 * not reject when no page is open to hear it.
 */
const channel = new BroadcastChannel('njv-db');

export const announceDbChange = (): void => channel.postMessage('changed');
export const onDbChange = (fn: () => void): void => channel.addEventListener('message', fn);
