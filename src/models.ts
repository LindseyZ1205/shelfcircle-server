import mongoose, { Schema } from "mongoose";
import { randomUUID } from "node:crypto";
export type Role = "READER" | "CURATOR" | "MODERATOR";
export type User = {
  _id: string; username: string; passwordHash: string; displayName: string; email: string; phone: string;
  bio: string; role: Role; readingGoal?: number; specialty?: string; moderationFocus?: string;
  createdAt: Date; updatedAt: Date;
};
export type Book = { _id: string; workId: string; title: string; authors: string[]; description: string; coverUrl: string; firstPublishYear: number | null; sourceUrl: string; updatedAt: Date };
export type Review = { _id: string; user: string; book: string; rating: number; text: string; createdAt: Date; updatedAt: Date };
export type Collection = { _id: string; user: string; title: string; description: string; createdAt: Date; updatedAt: Date };
export type Bookmark = { _id: string; user: string; book: string; createdAt: Date };
export type CollectionItem = { _id: string; collection: string; book: string; createdAt: Date };
export type Action = { _id: string; moderator: string; targetType: string; targetId: string; reason: string; title: string; createdAt: Date };
const id = { type: String, default: () => randomUUID() };
const opts = { versionKey: false, bufferCommands: false, timestamps: true } as const;
const userSchema = new Schema<User>({
  _id: id, username: { type: String, required: true, unique: true, immutable: true },
  passwordHash: { type: String, required: true }, displayName: { type: String, required: true },
  email: { type: String, default: "" }, phone: { type: String, default: "" }, bio: { type: String, default: "" },
}, { ...opts, discriminatorKey: "role" });
export const Users = mongoose.model<User>("User", userSchema);
// These are three distinct Mongoose user models, each with its own stored attributes.
export const ReaderProfile = Users.discriminator("ReaderProfile", new Schema({ readingGoal: { type: Number, min: 0, max: 1000, default: 12 } }), "READER");
export const CuratorProfile = Users.discriminator("CuratorProfile", new Schema({ specialty: { type: String, default: "General reading" } }), "CURATOR");
export const ModeratorProfile = Users.discriminator("ModeratorProfile", new Schema({ moderationFocus: { type: String, default: "Community safety" } }), "MODERATOR");
export const Books = mongoose.model<Book>("Book", new Schema<Book>({
  _id: { type: String, required: true }, workId: { type: String, required: true, unique: true },
  title: { type: String, required: true }, authors: [String], description: { type: String, default: "" },
  coverUrl: { type: String, default: "" }, firstPublishYear: { type: Number, default: null }, sourceUrl: String,
}, opts));
const reviewSchema = new Schema<Review>({
  _id: id, user: { type: String, ref: "User", required: true, index: true },
  book: { type: String, ref: "Book", required: true, index: true },
  rating: { type: Number, required: true, min: 1, max: 5 }, text: { type: String, required: true },
}, opts);
reviewSchema.index({ user: 1, book: 1 }, { unique: true });
export const Reviews = mongoose.model<Review>("Review", reviewSchema);
export const Collections = mongoose.model<Collection>("Collection", new Schema<Collection>({
  _id: id, user: { type: String, ref: "User", required: true, index: true },
  title: { type: String, required: true }, description: { type: String, default: "" },
}, opts));
const bookmarkSchema = new Schema<Bookmark>({ _id: id,
  user: { type: String, ref: "User", required: true }, book: { type: String, ref: "Book", required: true },
}, opts);
bookmarkSchema.index({ user: 1, book: 1 }, { unique: true });
export const Bookmarks = mongoose.model<Bookmark>("Bookmark", bookmarkSchema);
const collectionItemSchema = new Schema<CollectionItem>({ _id: id,
  collection: { type: String, ref: "Collection", required: true }, book: { type: String, ref: "Book", required: true },
}, opts);
collectionItemSchema.index({ collection: 1, book: 1 }, { unique: true });
export const CollectionItems = mongoose.model<CollectionItem>("CollectionItem", collectionItemSchema);
export const Actions = mongoose.model<Action>("ModerationAction", new Schema<Action>({
  _id: id, moderator: { type: String, ref: "User", required: true }, targetType: String,
  targetId: String, reason: String, title: String,
}, opts));
