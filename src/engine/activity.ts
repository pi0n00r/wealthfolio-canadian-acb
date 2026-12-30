import type { Txn } from "./types";
export const activityTag = (value: string | null) => (value ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
/** Acquisition forms already supported by the pooled engine. Openings are not purchases. */
export const isAcquisition = (t: Txn) => activityTag(t.type) === "BUY" ||
  ["DRIP", "DIVIDEND_IN_KIND", "STAKING_REWARD"].includes(activityTag(t.subtype));
