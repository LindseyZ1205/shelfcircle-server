import type { Express, Request } from "express";
import { randomUUID } from "node:crypto";
import { Actions, Bookmarks, Books, CollectionItems, Collections, CuratorProfile, ModeratorProfile, ReaderProfile, Reviews, Users, type Book, type Collection, type Review, type User } from "./models";
import { body, currentUser, HttpError, optionalUser, parameter, passwordHash, privateUser, publicUser, sessionLogin, string, verifyPassword } from "./security";
import { workId, type BookProvider } from "./openlibrary";

export default function routes(app: Express, provider: BookProvider) {
  const ensureBook = async (id: string) => {
    workId(id); const stored = await Books.findById(id).lean();
    if (stored) return stored;
    return Books.findByIdAndUpdate(id, { $set: await provider.details(id) }, { upsert: true, returnDocument: "after", runValidators: true }).lean();
  };
  const userView = async (id: string) => { const user = await Users.findById(id).lean(); return user ? publicUser(user) : { _id: id, displayName: "Former member", role: "READER" }; };
  const reviewView = async (review: Review) => ({ ...review, workId: review.book, author: await userView(review.user), book: await Books.findById(review.book).lean() });
  const collectionView = async (collection: Collection, detail = false) => {
    const entries = await CollectionItems.find({ collection: collection._id }).sort({ createdAt: 1 }).lean();
    const books = detail ? await Books.find({ _id: { $in: entries.map((item) => item.book) } }).lean() : [];
    return { ...collection, owner: await userView(collection.user), bookCount: entries.length, ...(detail ? { books } : {}) };
  };
  const bookmarkList = async (user: string, limit = 100) => Promise.all((await Bookmarks.find({ user }).sort({ createdAt: -1 }).limit(limit).lean()).map(async (item) => ({ ...item, workId: item.book, book: await Books.findById(item.book).lean() })));
  const ownedCollection = async (req: Request, id: string) => {
    const user = await currentUser(req);
    if (user.role !== "CURATOR") throw new HttpError(403, "Only curators can manage reading collections");
    const collection = await Collections.findById(id).lean(); if (!collection) throw new HttpError(404, "Collection not found");
    if (collection.user !== user._id) throw new HttpError(403, "You can only edit your own collection"); return collection;
  };
  const profilePatch = (input: Record<string, unknown>, user?: User) => {
    const patch: Record<string, string | number> = {};
    for (const key of ["displayName", "bio", "email", "phone"] as const) if (input[key] !== undefined) patch[key] = string(input[key], key, key === "bio" ? 1500 : 120, key === "displayName");
    if (patch.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(patch.email))) throw new HttpError(400, "Enter a valid email address");
    if (user && ((input.username !== undefined && input.username !== user.username) || (input.role !== undefined && input.role !== user.role))) throw new HttpError(400, "Username and role cannot be changed");
    const role = user?.role || input.role || "READER";
    if (role === "READER" && input.readingGoal !== undefined) {
      if (typeof input.readingGoal !== "number" || !Number.isInteger(input.readingGoal) || input.readingGoal < 0 || input.readingGoal > 1000) throw new HttpError(400, "Reading goal must be a whole number from 0 to 1000");
      patch.readingGoal = input.readingGoal;
    }
    if (role === "CURATOR" && input.specialty !== undefined) patch.specialty = string(input.specialty, "Specialty", 200, true);
    if (role === "MODERATOR" && input.moderationFocus !== undefined) patch.moderationFocus = string(input.moderationFocus, "Moderation focus", 200, true);
    return patch;
  };
  app.post("/api/auth/register", async (req, res) => {
    const input = body(req), username = string(input.username, "Username", 30, true).toLowerCase();
    if (!/^[a-z0-9_]{3,30}$/.test(username)) throw new HttpError(400, "Username needs 3–30 letters, numbers, or underscores");
    if (typeof input.password !== "string" || input.password.length < 8 || input.password.length > 128) throw new HttpError(400, "Password must contain 8–128 characters");
    const role = input.role ?? "READER"; if (role !== "READER" && role !== "CURATOR") throw new HttpError(400, "Choose Reader or Curator");
    if (await Users.exists({ username })) throw new HttpError(409, "That username is already taken");
    const Model = role === "READER" ? ReaderProfile : CuratorProfile;
    const user = (await Model.create({ ...profilePatch(input), username, displayName: string(input.displayName ?? username, "Display name", 120, true), passwordHash: await passwordHash(input.password) })).toObject() as User;
    await sessionLogin(req, user._id); res.status(201).json(privateUser(user));
  });
  app.post("/api/auth/signin", async (req, res) => {
    const input = body(req), username = string(input.username, "Username", 30, true).toLowerCase();
    if (typeof input.password !== "string" || input.password.length > 128) throw new HttpError(400, "Invalid password");
    const user = await Users.findOne({ username }).lean();
    if (!user || !await verifyPassword(input.password, user.passwordHash)) throw new HttpError(401, "Incorrect username or password");
    await sessionLogin(req, user._id); res.json(privateUser(user));
  });
  app.post("/api/auth/signout", (req, res, next) => { req.session.destroy((error) => { if (error) return next(error); res.clearCookie("shelfcircle.sid", { path: "/", httpOnly: true }); res.sendStatus(200); }); });
  app.get("/api/me", async (req, res) => { res.json(privateUser(await currentUser(req))); });
  app.put("/api/me", async (req, res) => {
    const user = await currentUser(req), patch = profilePatch(body(req), user);
    const options = { returnDocument: "after", runValidators: true } as const;
    const updated = await (user.role === "READER" ? ReaderProfile.findByIdAndUpdate(user._id, { $set: patch }, options).lean() : user.role === "CURATOR" ? CuratorProfile.findByIdAndUpdate(user._id, { $set: patch }, options).lean() : ModeratorProfile.findByIdAndUpdate(user._id, { $set: patch }, options).lean());
    if (!updated) throw new HttpError(404, "Profile not found");
    res.json(privateUser(updated));
  });
  app.get("/api/users/:id", async (req, res) => {
    const id = parameter(req, "id"), user = await Users.findById(id).lean(); if (!user) throw new HttpError(404, "Member not found");
    res.json({ user: publicUser(user), reviews: await Promise.all((await Reviews.find({ user: id }).sort({ createdAt: -1 }).limit(30).lean()).map(reviewView)), collections: await Promise.all((await Collections.find({ user: id }).sort({ createdAt: -1 }).limit(30).lean()).map((item) => collectionView(item))), bookmarks: await bookmarkList(id, 30) });
  });
  app.get("/api/home", async (req, res) => {
    const user = await optionalUser(req);
    res.json({ reviews: await Promise.all((await Reviews.find().sort({ createdAt: -1 }).limit(12).lean()).map(reviewView)), collections: await Promise.all((await Collections.find().sort({ createdAt: -1 }).limit(8).lean()).map((item) => collectionView(item))), personal: user ? { bookmarks: await bookmarkList(user._id, 6), reviews: await Promise.all((await Reviews.find({ user: user._id }).sort({ createdAt: -1 }).limit(6).lean()).map(reviewView)) } : null });
  });
  app.get("/api/books/search", async (req, res) => {
    const query = string(req.query.q, "Search", 120, true); if (query.length < 2) throw new HttpError(400, "Enter at least two characters");
    res.json(await provider.search(query));
  });
  app.get("/api/books/:workId", async (req, res) => {
    const id = workId(parameter(req, "workId"));
    const remote = await provider.details(id);
    const existing = await Books.findById(id).lean();
    // A direct work response may omit author names/year that were known from search.
    const book = await Books.findByIdAndUpdate(id, { $set: { ...remote, authors: remote.authors.length ? remote.authors : existing?.authors || [], firstPublishYear: remote.firstPublishYear ?? existing?.firstPublishYear ?? null } }, { upsert: true, returnDocument: "after", runValidators: true }).lean();
    const memberships = await CollectionItems.find({ book: id }).lean();
    res.json({ book, reviews: await Promise.all((await Reviews.find({ book: id }).sort({ createdAt: -1 }).lean()).map(reviewView)), collections: await Promise.all((await Collections.find({ _id: { $in: memberships.map((item) => item.collection) } }).lean()).map((item) => collectionView(item))) });
  });
  const readReview = (input: Record<string, unknown>) => {
    if (typeof input.rating !== "number" || !Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) throw new HttpError(400, "Choose a rating from 1 to 5");
    return { rating: input.rating, text: string(input.text, "Review", 5000, true) };
  };
  app.post("/api/reviews", async (req, res) => {
    const user = await currentUser(req), input = body(req), id = workId(string(input.workId, "Book", 50, true)); await ensureBook(id);
    if (await Reviews.exists({ user: user._id, book: id })) throw new HttpError(409, "You already reviewed this book. Edit your existing review instead.");
    res.status(201).json(await reviewView((await Reviews.create({ user: user._id, book: id, ...readReview(input) })).toObject()));
  });
  app.put("/api/reviews/:id", async (req, res) => {
    const user = await currentUser(req), id = parameter(req, "id"), review = await Reviews.findById(id).lean();
    if (!review) throw new HttpError(404, "Review not found"); if (review.user !== user._id) throw new HttpError(403, "You can only edit your own review");
    const updated = await Reviews.findOneAndUpdate({ _id: id, user: user._id }, { $set: readReview(body(req)) }, { returnDocument: "after", runValidators: true }).lean();
    res.json(await reviewView(updated!));
  });
  app.delete("/api/reviews/:id", async (req, res) => {
    const user = await currentUser(req), id = parameter(req, "id"), review = await Reviews.findById(id).lean();
    if (!review) throw new HttpError(404, "Review not found"); if (review.user !== user._id) throw new HttpError(403, "You can only delete your own review");
    await Reviews.deleteOne({ _id: id, user: user._id }); res.sendStatus(200);
  });
  app.get("/api/bookmarks", async (req, res) => { res.json(await bookmarkList((await currentUser(req))._id)); });
  app.post("/api/bookmarks", async (req, res) => {
    const user = await currentUser(req), id = workId(string(body(req).workId, "Book", 50, true)); const book = await ensureBook(id);
    const saved = await Bookmarks.findOneAndUpdate({ user: user._id, book: id }, { $setOnInsert: { _id: randomUUID() } }, { upsert: true, returnDocument: "after" }).lean();
    res.status(201).json({ ...saved, workId: id, book });
  });
  app.delete("/api/bookmarks/:workId", async (req, res) => { await Bookmarks.deleteOne({ user: (await currentUser(req))._id, book: workId(parameter(req, "workId")) }); res.sendStatus(200); });
  app.get("/api/collections", async (_req, res) => { res.json(await Promise.all((await Collections.find().sort({ createdAt: -1 }).limit(100).lean()).map((item) => collectionView(item)))); });
  app.post("/api/collections", async (req, res) => {
    const user = await currentUser(req); if (user.role !== "CURATOR") throw new HttpError(403, "Only curators can create collections");
    const input = body(req), saved = await Collections.create({ user: user._id, title: string(input.title, "Title", 150, true), description: string(input.description ?? "", "Description", 3000) });
    res.status(201).json(await collectionView(saved.toObject(), true));
  });
  app.get("/api/collections/:id", async (req, res) => { const collection = await Collections.findById(parameter(req, "id")).lean(); if (!collection) throw new HttpError(404, "Collection not found"); res.json(await collectionView(collection, true)); });
  app.put("/api/collections/:id", async (req, res) => {
    const collection = await ownedCollection(req, parameter(req, "id")), input = body(req);
    const saved = await Collections.findByIdAndUpdate(collection._id, { $set: { title: string(input.title ?? collection.title, "Title", 150, true), description: string(input.description ?? collection.description, "Description", 3000) } }, { returnDocument: "after", runValidators: true }).lean();
    res.json(await collectionView(saved!, true));
  });
  const deleteCollection = async (id: string) => { await Collections.deleteOne({ _id: id }); await CollectionItems.deleteMany({ collection: id }); };
  app.delete("/api/collections/:id", async (req, res) => { const collection = await ownedCollection(req, parameter(req, "id")); await deleteCollection(collection._id); res.sendStatus(200); });
  app.post("/api/collections/:id/books", async (req, res) => {
    const collection = await ownedCollection(req, parameter(req, "id")), id = workId(string(body(req).workId, "Book", 50, true)); await ensureBook(id);
    await CollectionItems.updateOne({ collection: collection._id, book: id }, { $setOnInsert: { _id: randomUUID() } }, { upsert: true });
    res.status(201).json(await collectionView(collection, true));
  });
  app.delete("/api/collections/:id/books/:workId", async (req, res) => { const collection = await ownedCollection(req, parameter(req, "id")); await CollectionItems.deleteOne({ collection: collection._id, book: workId(parameter(req, "workId")) }); res.json(await collectionView(collection, true)); });
  const moderator = async (req: Request) => { const user = await currentUser(req); if (user.role !== "MODERATOR") throw new HttpError(403, "Moderator access is required"); return user; };
  app.get("/api/moderation", async (req, res) => {
    await moderator(req); res.json({ reviews: await Promise.all((await Reviews.find().sort({ createdAt: -1 }).limit(100).lean()).map(reviewView)), collections: await Promise.all((await Collections.find().sort({ createdAt: -1 }).limit(100).lean()).map((item) => collectionView(item))), actions: await Actions.find().sort({ createdAt: -1 }).limit(100).lean() });
  });
  app.delete("/api/moderation/reviews/:id", async (req, res) => {
    const user = await moderator(req), reason = string(body(req).reason, "Reason", 500, true), id = parameter(req, "id"), review = await Reviews.findById(id).lean();
    if (!review) throw new HttpError(404, "Review not found");
    await Reviews.deleteOne({ _id: id }); await Actions.create({ moderator: user._id, targetType: "review", targetId: id, reason, title: review.text.slice(0, 150) }); res.sendStatus(200);
  });
  app.delete("/api/moderation/collections/:id", async (req, res) => {
    const user = await moderator(req), reason = string(body(req).reason, "Reason", 500, true), id = parameter(req, "id"), collection = await Collections.findById(id).lean();
    if (!collection) throw new HttpError(404, "Collection not found");
    await deleteCollection(id); await Actions.create({ moderator: user._id, targetType: "collection", targetId: id, reason, title: collection.title }); res.sendStatus(200);
  });
}
