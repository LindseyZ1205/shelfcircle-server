import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import { Actions, Bookmarks, Books, CollectionItems, Collections, CuratorProfile, ModeratorProfile, ReaderProfile, Reviews, Users } from "./models";
import { passwordHash } from "./security";
export async function connectDatabase(uri = process.env.DATABASE_CONNECTION_STRING) {
  if (!uri) throw new Error("DATABASE_CONNECTION_STRING is required");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  const name = mongoose.connection.name;
  if (name !== "shelfcircle_final" && !(process.env.NODE_ENV === "test" && /^shelfcircle_final_test_[a-z0-9_]+$/.test(name))) {
    await mongoose.disconnect(); throw new Error("ShelfCircle requires its isolated shelfcircle_final database");
  }
  await Promise.all([Users.init(), Books.init(), Reviews.init(), Collections.init(), Bookmarks.init(), CollectionItems.init(), Actions.init()]);
  await seed();
}
export async function disconnectDatabase() { await mongoose.disconnect(); }
async function seed() {
  const meta = mongoose.connection.db!.collection<{ _id: string; completedAt: Date }>("seed_metadata");
  if (await meta.findOne({ _id: "shelfcircle-v1" })) return;
  const password = await passwordHash("ShelfDemo123!");
  const base = { passwordHash: password, bio: "Fictional classroom demo account. Do not enter private information.", email: "", phone: "" };
  if (!await Users.exists({ username: "reader_demo" })) await ReaderProfile.create({ ...base, _id: "reader_demo", username: "reader_demo", displayName: "Demo Reader", readingGoal: 12 });
  if (!await Users.exists({ username: "curator_demo" })) await CuratorProfile.create({ ...base, _id: "curator_demo", username: "curator_demo", displayName: "Demo Curator", specialty: "Classic fiction" });
  if (!await Users.exists({ username: "moderator_demo" })) await ModeratorProfile.create({ ...base, _id: "moderator_demo", username: "moderator_demo", displayName: "Demo Moderator", moderationFocus: "Respectful book discussions" });
  await Books.updateOne({ _id: "OL66554W" }, { $setOnInsert: { workId: "OL66554W", title: "Pride and Prejudice", authors: ["Jane Austen"], description: "A classic novel by Jane Austen, first published in 1813.", coverUrl: "", firstPublishYear: 1813, sourceUrl: "https://openlibrary.org/works/OL66554W" } }, { upsert: true });
  await Reviews.updateOne({ user: "reader_demo", book: "OL66554W" }, { $setOnInsert: { _id: "demo-review", rating: 5, text: "Demo review: I enjoyed the character development and the social observations in this classic." } }, { upsert: true });
  await Collections.updateOne({ _id: "demo-classics" }, { $setOnInsert: { user: "curator_demo", title: "Demo: Classic fiction", description: "A fictional curator's starter shelf for exploring classics." } }, { upsert: true });
  await CollectionItems.updateOne({ collection: "demo-classics", book: "OL66554W" }, { $setOnInsert: { _id: randomUUID() } }, { upsert: true });
  await Bookmarks.updateOne({ user: "reader_demo", book: "OL66554W" }, { $setOnInsert: { _id: randomUUID() } }, { upsert: true });
  await meta.updateOne({ _id: "shelfcircle-v1" }, { $setOnInsert: { completedAt: new Date() } }, { upsert: true });
}
