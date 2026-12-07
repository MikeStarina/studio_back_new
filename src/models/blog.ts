import mongoose from "mongoose";
import { rewriteLegacyMediaUrl } from "../utils/media-url";

interface IBlog {
  post_id: number;
  title: string;
  subtitle: string;
  slug: string;
  createdAt: string;
  cover: string;
  likes: number;
  hashtags: Array<string>;
  author: string;
  blog: { __html: string };
  isActive: boolean;
  source?: string;
  editedAt?: Date;
  publishedAt?: Date;
}

const blogSchema = new mongoose.Schema<IBlog>({
  post_id: {
    type: Number,
    required: true,
  },
  title: {
    type: String,
    required: true,
  },
  subtitle: {
    type: String,
  },
  slug: {
    type: String,
    required: true,
    unique: true,
  },
  createdAt: {
    type: String,
  },
  // Drafts may have no cover; updateBlog refuses to publish a post without one.
  cover: {
    type: String,
    default: "",
  },
  likes: {
    type: Number,
    default: 0,
  },
  hashtags: {
    type: [String],
    default: [],
  },
  blog: {
    type: { __html: String },
    required: true,
  },
  author: {
    type: String,
  },
  isActive: {
    type: Boolean,
    default: true,
  },
  source: {
    type: String,
  },
  // Set by the admin form: an imported draft is replaced by a repeated import only while both are empty.
  editedAt: {
    type: Date,
  },
  publishedAt: {
    type: Date,
  },
});

const rewriteCover = (_doc: unknown, ret: { cover?: string }) => {
  if (typeof ret.cover === "string") {
    ret.cover = rewriteLegacyMediaUrl(ret.cover);
  }
  return ret;
};

blogSchema.set("toJSON", { transform: rewriteCover });
blogSchema.set("toObject", { transform: rewriteCover });

export default mongoose.model<IBlog>("blog", blogSchema);
