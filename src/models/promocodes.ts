import mongoose from "mongoose";

export type TPromocodeMechanic = "discount" | "freeShipping";

export interface IPromocode {
  name: string;
  mechanic: TPromocodeMechanic;
  discounted_item: string;
  discount_ratio: number;
  qty: number;
  message: string;
  isActive: boolean;
  expiresAt: Date | null;
}

const promocode = new mongoose.Schema<IPromocode>(
  {
    // Stored uppercase: the cart check uppercases what the customer typed.
    name: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    mechanic: {
      type: String,
      enum: ["discount", "freeShipping"],
      default: "discount",
    },
    discounted_item: { type: String, default: "all" },
    // Price multiplier: 0.9 means 10% off. 1 for freeShipping.
    discount_ratio: { type: Number, required: true, min: 0.01, max: 1, default: 1 },
    qty: { type: Number, default: -1 },
    message: { type: String, default: "" },
    // Codes created before these fields existed have neither: treat as active and open-ended.
    isActive: { type: Boolean, default: true },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export default mongoose.model<IPromocode>("promocode", promocode);
