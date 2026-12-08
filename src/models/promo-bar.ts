import mongoose from "mongoose";

export interface IPromoBar {
  enabled: boolean;
  kind: "collab" | "text";
  collabSlug: string;
  badge: string;
  textLong: string;
  textShort: string;
  link: string;
  showHomeCard: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
}

// A single document: the controller always reads and writes the first one.
const promoBarSchema = new mongoose.Schema<IPromoBar>(
  {
    enabled: { type: Boolean, default: false },
    kind: { type: String, enum: ["collab", "text"], default: "collab" },
    collabSlug: { type: String, default: "", trim: true },
    badge: { type: String, default: "", trim: true },
    textLong: { type: String, default: "", trim: true },
    textShort: { type: String, default: "", trim: true },
    link: { type: String, default: "", trim: true },
    showHomeCard: { type: Boolean, default: false },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export default mongoose.model<IPromoBar>("promobar", promoBarSchema);
