import mongoose from "mongoose";

interface IProduct {
  slug: String;
  name: String;
  oneCCode: String;
  description: String;
  links: String[];
  type: String;
  price: Number;
  shippingParams: {
    weight: Number;
    width: Number;
    length: Number;
    depth: Number;
  };
  stock: String;
  color: String;
  category: mongoose.Types.ObjectId[];
  tags: mongoose.Types.ObjectId[];
  isSale: boolean;
  isForPrinting: boolean;
  isVisible: boolean;
  image_url: String;
  galleryPhotos: String[];
  photos: String[];
  editor_front_view: String;
  editor_back_view: String;
  editor_lsleeve_view: String;
  editor_rsleeve_view: String;
  sizes: Array<{ name: String; qty: number }>;
  friends: String;
  internal_id?: String;
  order: Number;
  createdAt?: Date;
  updatedAt?: Date;
}

const productSchema = new mongoose.Schema<IProduct>({
  slug: {
    type: String,
    required: true,
    unique: true,
    trim: true,
  },
  name: {
    type: String,
    required: true,
  },
  oneCCode: {
    type: String,
  },
  description: {
    type: String,
    required: true,
  },
  links: [
    {
      type: String,
    },
  ],
  type: {
    type: String,
    required: true,
  },
  price: {
    type: Number,
    required: true,
  },
  shippingParams: {
    weight: { type: Number, required: false },
    width: { type: Number, required: false },
    length: { type: Number, required: false },
    depth: { type: Number, required: false },
  },
  stock: {
    type: String,
    default: "studio", //supplier
  },
  color: {
    type: String,
    required: true,
  },
  category: {
    type: [{ type: mongoose.Schema.Types.ObjectId, ref: "category" }],
    required: true,
    validate: {
      validator: (value: unknown) => Array.isArray(value) && value.length > 0,
      message: "Укажите хотя бы одну категорию",
    },
  },
  tags: {
    type: [{ type: mongoose.Schema.Types.ObjectId, ref: "tag" }],
    default: [],
  },
  isSale: {
    type: Boolean,
    default: false,
  },
  isForPrinting: {
    type: Boolean,
    default: true,
  },
  // Hidden products stay in the admin but are not served to the public catalog.
  isVisible: {
    type: Boolean,
    default: true,
  },
  image_url: {
    type: String,
    required: false,
  },
  galleryPhotos: [
    {
      type: String,
    },
  ],
  photos: [
    {
      type: String,
    },
  ],
  editor_front_view: {
    type: String,
  },
  editor_back_view: {
    type: String,
  },
  editor_lsleeve_view: {
    type: String,
  },
  editor_rsleeve_view: {
    type: String,
  },
  sizes: {
    type: [
      {
        name: {
          type: String,
          required: true,
          trim: true,
        },
        qty: {
          type: Number,
        },
      },
    ],
    validate: {
      validator: (value: unknown) => {
        if (!Array.isArray(value) || value.length < 1) return false;
        return value.every(
          (s) =>
            s &&
            typeof s === "object" &&
            typeof (s as { name?: unknown }).name === "string" &&
            String((s as { name: string }).name).trim() !== ""
        );
      },
      message: "Добавьте хотя бы один размер",
    },
  },
  friends: {
    type: String,
  },
  internal_id: {
    type: String,
    trim: true,
  },
  order: {
    type: Number,
    default: 0,
  },
}, { timestamps: true });

productSchema.index({ internal_id: 1 });

export default mongoose.model<IProduct>("product", productSchema);

/*
{
  "_id": {
    "$oid": "63d55260daff3d800c44e1ba"
  },
  "shipping": "Самовывоз из студии",
  "isPayed": false,
  "order_details": [],
  "__v": 0
}

*/

/*
  "shippingParams": {
    "weight": 300,
    "width": 22,
    "length": 16,
    "depth": 8
  },


  "shippingParams": {
    "weight": 900,
    "width": 32,
    "length": 22,
    "depth": 10
  },
*/
