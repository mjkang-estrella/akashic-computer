// Matches 150s controller heartbeat with 2x tolerance so one delayed heartbeat never flaps offline.
export const CONNECTOR_FRESHNESS_MS = 300_000;

export const isConnectorFresh = (lastSeenAt: number, now: number) =>
  now - lastSeenAt < CONNECTOR_FRESHNESS_MS;
