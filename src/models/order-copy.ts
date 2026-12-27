import mongoose from "mongoose";

/** What is known about the copy of one order: kept apart, the order itself is never written. */
export interface IOrderCopy {
  _id: string;
  /** Payload the receiver has accepted last. No value: it has nothing yet. */
  sentHash?: string;
  /** Payload tried last and not accepted; a changed order is tried at once. */
  failedHash?: string;
  failures: number;
  retryAt?: Date;
}

const orderCopySchema = new mongoose.Schema<IOrderCopy>({
  _id: { type: String, required: true },
  sentHash: { type: String },
  failedHash: { type: String },
  failures: { type: Number, default: 0 },
  retryAt: { type: Date },
});

export default mongoose.model("order_copy", orderCopySchema);
