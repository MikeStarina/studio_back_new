import mongoose from "mongoose";

/**
 * One online payment of one checkout: a mixed cart is two orders and one payment.
 * Each try is an attempt with its own OrderId at the bank (ST-0070-1, ST-0070-2…).
 */
export type TPaymentStatus =
  | "awaiting"
  | "paid"
  | "failed"
  | "expired"
  | "canceled"
  | "refunded"
  | "partially_refunded";

export interface IPaymentAttempt {
  orderId: string;
  paymentId: string;
  paymentUrl: string;
  createdAt: Date;
  expiresAt: Date;
  checkedAt?: Date;
}

export interface IPayment {
  orders: mongoose.Types.ObjectId[];
  numbers: string[];
  /** Kopecks, as the bank counts. */
  amount: number;
  items: Array<Record<string, unknown>>;
  status: TPaymentStatus;
  /** Secret of the customer's payment page link. */
  key: string;
  attempts: IPaymentAttempt[];
  paidPaymentId?: string;
  paidAt?: Date;
  /** A second attempt was paid after the first: the manager refunds it. */
  doubleCharge?: string[];
  notices: Array<{ at: Date; paymentId: string; status: string; amount?: number; success?: boolean; errorCode?: string }>;
  createdAt: Date;
}

const paymentSchema = new mongoose.Schema<IPayment>({
  orders: [{ type: mongoose.Schema.Types.ObjectId, ref: "order" }],
  numbers: [{ type: String }],
  amount: { type: Number, required: true },
  items: [{ type: Object }],
  status: {
    type: String,
    enum: ["awaiting", "paid", "failed", "expired", "canceled", "refunded", "partially_refunded"],
    required: true,
  },
  key: { type: String, required: true },
  attempts: [{
    orderId: { type: String, required: true },
    paymentId: { type: String, required: true },
    paymentUrl: { type: String, required: true },
    createdAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    checkedAt: { type: Date },
    _id: false,
  }],
  paidPaymentId: { type: String },
  paidAt: { type: Date },
  doubleCharge: [{ type: String }],
  notices: [{
    at: { type: Date },
    paymentId: { type: String },
    status: { type: String },
    amount: { type: Number },
    success: { type: Boolean },
    errorCode: { type: String },
    _id: false,
  }],
  createdAt: { type: Date, default: Date.now },
});

paymentSchema.index({ "attempts.paymentId": 1 });
paymentSchema.index({ orders: 1 });

export default mongoose.model<IPayment>("payment", paymentSchema);
