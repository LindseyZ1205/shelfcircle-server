import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { createApp } from "../app";
import { connectDatabase, disconnectDatabase } from "../src/database";
import { Books, Bookmarks, Collections, CollectionItems, ReaderProfile, CuratorProfile, ModeratorProfile, Reviews, Users } from "../src/models";
import type { BookProvider } from "../src/openlibrary";
import { HttpError, verifyPassword } from "../src/security";

const provider: BookProvider = {
  async search() { return { docs: [await this.details("OL1W")], numFound: 1 }; },
  async details(id) { if (id === "OL404W") throw new HttpError(404, "Book not found"); return { _id: id, workId: id, title: `Test book ${id}`, authors: ["Test Author"], description: "A test fixture", coverUrl: "", firstPublishYear: 2000, sourceUrl: `https://openlibrary.org/works/${id}` }; },
};
let mongo: MongoMemoryServer, app: ReturnType<typeof createApp>, server: Server, base: string;
async function start() { app = createApp(provider); await app.locals.sessionStore.collectionP; server = app.listen(0); await new Promise<void>((resolve) => server.on("listening", resolve)); const address = server.address(); assert.ok(address && typeof address !== "string"); base = `http://127.0.0.1:${address.port}`; }
async function stop() { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); await app.locals.sessionStore.close(); }
class Client {
  cookie = "";
  async call(path: string, method = "GET", data?: unknown, headers: Record<string,string> = {}) {
    const response = await fetch(base + path, { method, headers: { ...(data !== undefined ? { "Content-Type": "application/json" } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers }, ...(data !== undefined ? { body: JSON.stringify(data) } : {}) });
    const cookie = response.headers.get("set-cookie"); if (cookie) this.cookie = cookie.split(";")[0];
    const text = await response.text(); let result: any; try { result = JSON.parse(text); } catch { result = text; }
    return { status: response.status, body: result, headers: response.headers };
  }
  async login(username: string) { const res = await this.call("/api/auth/signin", "POST", { username, password: "ShelfDemo123!" }); assert.equal(res.status, 200, JSON.stringify(res.body)); return res.body; }
}
const anonymous = new Client(), reader = new Client(), curator = new Client(), moderator = new Client(), other = new Client();
let readerId: string, collectionId: string, reviewId: string;
function noPrivate(value: unknown) { const json = JSON.stringify(value); assert.doesNotMatch(json, /"(?:passwordHash|password|email|phone)"/); }
before(async () => {
  process.env.NODE_ENV = "test"; process.env.SERVER_ENV = "development"; process.env.CLIENT_URL = "http://localhost:3014"; process.env.SESSION_SECRET = "test-only-stable-session-secret-at-least-32";
  mongo = await MongoMemoryServer.create(); process.env.DATABASE_CONNECTION_STRING = mongo.getUri("shelfcircle_final_test_integration"); await connectDatabase(); await start();
  readerId = (await reader.login("reader_demo"))._id; await curator.login("curator_demo"); await moderator.login("moderator_demo");
});
after(async () => { if (server) await stop(); await disconnectDatabase(); if (mongo) await mongo.stop(); });

test("anonymous reads, remote search/details composition, and response privacy", async () => {
  const home = await anonymous.call("/api/home"); assert.equal(home.status, 200); assert.equal(home.body.personal, null); noPrivate(home.body); assert.equal(home.body.reviews[0].workId, "OL66554W");
  const search = await anonymous.call("/api/books/search?q=classic"); assert.equal(search.status, 200); assert.equal(search.body.docs[0].workId, "OL1W");
  const detail = await anonymous.call("/api/books/OL1W"); assert.equal(detail.status, 200); assert.equal(detail.body.book.title, "Test book OL1W");
  assert.equal((await anonymous.call("/api/me")).status, 401);
  assert.equal((await anonymous.call("/api/bookmarks", "POST", { workId: "OL1W" })).status, 401);
  assert.equal((await anonymous.call("/api/reviews", "POST", { workId: "OL1W", rating: 4, text: "Nice" })).status, 401);
  assert.equal((await anonymous.call("/api/books/OL404W")).status, 404);
});
test("three real profile models; registration and private immutable profile fields", async () => {
  assert.equal(await ReaderProfile.countDocuments(), 1); assert.equal(await CuratorProfile.countDocuments(), 1); assert.equal(await ModeratorProfile.countDocuments(), 1);
  const user = await other.call("/api/auth/register", "POST", { username: "other_curator", password: "ShelfDemo123!", displayName: "Another curator", role: "CURATOR", specialty: "Poetry", email: "fiction@example.invalid", phone: "demo-private" });
  assert.equal(user.status, 201); assert.equal(user.body.specialty, "Poetry"); assert.equal(user.body.role, "CURATOR"); assert.ok(user.body.email); assert.equal(user.body.passwordHash, undefined);
  const publicProfile = await reader.call(`/api/users/${user.body._id}`); noPrivate(publicProfile.body); assert.equal(publicProfile.body.user.specialty, "Poetry");
  const stored = await CuratorProfile.findById(user.body._id).lean(); assert.ok(stored); assert.match(stored.passwordHash, /^scrypt\$/); assert.ok(await verifyPassword("ShelfDemo123!", stored.passwordHash));
  assert.equal((await other.call("/api/me", "PUT", { username: "changed" })).status, 400);
  assert.equal((await other.call("/api/me", "PUT", { role: "MODERATOR" })).status, 400);
  const updated = await reader.call("/api/me", "PUT", { readingGoal: 25, bio: "Updated bio", email: "reader@example.invalid" }); assert.equal(updated.status, 200); assert.equal(updated.body.readingGoal, 25);
  assert.equal((await anonymous.call("/api/auth/register", "POST", { username: "badmod", password: "ShelfDemo123!", role: "MODERATOR" })).status, 400);
  assert.equal((await anonymous.call("/api/auth/register", "POST", { username: "reader_demo", password: "ShelfDemo123!", role: "READER" })).status, 409);
});
test("review CRUD ownership, immutable identity, validation, and one review per book", async () => {
  const created = await reader.call("/api/reviews", "POST", { workId: "OL1W", rating: 4, text: "Useful book" }); assert.equal(created.status, 201); reviewId = created.body._id; assert.equal(created.body.workId, "OL1W"); noPrivate(created.body);
  assert.equal((await curator.call(`/api/reviews/${reviewId}`, "PUT", { rating: 1, text: "Hijack" })).status, 403);
  assert.equal((await curator.call(`/api/reviews/${reviewId}`, "DELETE")).status, 403);
  assert.equal((await reader.call("/api/reviews", "POST", { workId: "OL1W", rating: 4, text: "Duplicate" })).status, 409);
  assert.equal((await reader.call(`/api/reviews/${reviewId}`, "PUT", { rating: 10, text: "Bad" })).status, 400);
  const updated = await reader.call(`/api/reviews/${reviewId}`, "PUT", { rating: 5, text: "Updated review", _id: "bad", user: "curator_demo", book: "OL2W" }); assert.equal(updated.status, 200); assert.equal(updated.body._id, reviewId); assert.equal(updated.body.user, readerId); assert.equal(updated.body.workId, "OL1W");
});
test("curator collection CRUD and ownership; both many-to-many joins stay unique", async () => {
  assert.equal((await reader.call("/api/collections", "POST", { title: "No" })).status, 403);
  const created = await curator.call("/api/collections", "POST", { title: "Science shelf", description: "My favorites" }); assert.equal(created.status, 201); collectionId = created.body._id; assert.equal(created.body.owner._id, "curator_demo");
  assert.equal((await other.call(`/api/collections/${collectionId}`, "PUT", { title: "Hijack" })).status, 403);
  assert.equal((await other.call(`/api/collections/${collectionId}/books`, "POST", { workId: "OL1W" })).status, 403);
  assert.equal((await curator.call(`/api/collections/${collectionId}`, "PUT", { title: "Updated shelf" })).body.title, "Updated shelf");
  for (let i = 0; i < 2; i++) assert.equal((await curator.call(`/api/collections/${collectionId}/books`, "POST", { workId: "OL1W" })).status, 201);
  assert.equal(await CollectionItems.countDocuments({ collection: collectionId, book: "OL1W" }), 1);
  const detail = await anonymous.call(`/api/collections/${collectionId}`); assert.equal(detail.body.bookCount, 1); assert.equal(detail.body.books[0].workId, "OL1W"); noPrivate(detail.body);
  await curator.call(`/api/collections/${collectionId}/books/OL1W`, "DELETE"); assert.equal((await anonymous.call(`/api/collections/${collectionId}`)).body.bookCount, 0);
  await curator.call(`/api/collections/${collectionId}/books`, "POST", { workId: "OL1W" });
  for (let i = 0; i < 2; i++) assert.equal((await reader.call("/api/bookmarks", "POST", { workId: "OL1W" })).status, 201);
  assert.equal(await Bookmarks.countDocuments({ user: readerId, book: "OL1W" }), 1);
  await other.call("/api/bookmarks/OL1W", "DELETE"); assert.equal(await Bookmarks.countDocuments({ user: readerId, book: "OL1W" }), 1);
});
test("NoSQL objects, invalid work IDs, hostile origins, and invalid input are rejected", async () => {
  assert.equal((await anonymous.call("/api/auth/signin", "POST", { username: { $ne: null }, password: "password" })).status, 400);
  assert.equal((await anonymous.call("/api/books/search?q[bad]=x")).status, 400);
  assert.equal((await reader.call("/api/bookmarks", "POST", { workId: "https://evil.example/" })).status, 400);
  assert.equal((await anonymous.call("/api/books/not-a-work")).status, 400);
  assert.equal((await reader.call("/api/me", "PUT", { bio: "bad" }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await reader.call("/api/me", "PUT", { bio: "bad" }, { "Sec-Fetch-Site": "cross-site" })).status, 403);
  const allowed = await reader.call("/api/me", "GET", undefined, { Origin: "http://localhost:3014" }); assert.equal(allowed.headers.get("access-control-allow-origin"), "http://localhost:3014"); assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");
});
test("Mongo data and independent user sessions survive application restart", async () => {
  const savedCookie = reader.cookie; await stop(); await disconnectDatabase(); await connectDatabase(); await start(); assert.equal(reader.cookie, savedCookie);
  assert.equal((await reader.call("/api/me")).body._id, readerId); assert.equal((await curator.call("/api/me")).body.role, "CURATOR"); assert.equal((await moderator.call("/api/me")).body.role, "MODERATOR");
  assert.equal((await reader.call("/api/me")).body.readingGoal, 25); assert.equal(await Reviews.countDocuments({ _id: reviewId }), 1); assert.equal(await CollectionItems.countDocuments({ collection: collectionId }), 1);
});
test("moderator-only queue; reason required; deletion audits and clears collection joins", async () => {
  assert.equal((await reader.call("/api/moderation")).status, 403);
  assert.equal((await curator.call(`/api/moderation/reviews/${reviewId}`, "DELETE", { reason: "No" })).status, 403);
  assert.equal((await moderator.call(`/api/moderation/reviews/${reviewId}`, "DELETE", { reason: " " })).status, 400);
  assert.equal((await moderator.call(`/api/moderation/reviews/${reviewId}`, "DELETE", { reason: "Test cleanup" })).status, 200);
  assert.equal((await moderator.call(`/api/moderation/collections/${collectionId}`, "DELETE", { reason: "Test cleanup" })).status, 200);
  assert.equal(await CollectionItems.countDocuments({ collection: collectionId }), 0);
  const queue = await moderator.call("/api/moderation"); assert.equal(queue.status, 200); assert.equal(queue.body.actions.length, 2); noPrivate(queue.body);
});
test("owners can delete their own content; signout removes only that login", async () => {
  const created = await reader.call("/api/reviews", "POST", { workId: "OL2W", rating: 3, text: "Temporary" }); assert.equal(created.status, 201); assert.equal((await reader.call(`/api/reviews/${created.body._id}`, "DELETE")).status, 200);
  const shelf = await curator.call("/api/collections", "POST", { title: "Temp" }); await curator.call(`/api/collections/${shelf.body._id}/books`, "POST", { workId: "OL2W" }); assert.equal((await curator.call(`/api/collections/${shelf.body._id}`, "DELETE")).status, 200); assert.equal(await CollectionItems.countDocuments({ collection: shelf.body._id }), 0);
  assert.equal((await reader.call("/api/bookmarks/OL1W", "DELETE")).status, 200); assert.equal(await Bookmarks.countDocuments({ user: readerId, book: "OL1W" }), 0);
  assert.equal((await reader.call("/api/auth/signout", "POST")).status, 200); assert.equal((await reader.call("/api/me")).status, 401); assert.equal((await curator.call("/api/me")).status, 200);
  assert.equal(await Users.countDocuments(), 4);
});

test("public profiles and full list pages keep older content beyond previous limits", async () => {
  const owner = (await other.call("/api/me")).body._id;
  const ids = Array.from({ length: 105 }, (_, i) => `OL${9000000 + i}W`);
  const shelves = ids.map((_, i) => `full-list-collection-${i}`);
  const reviewIds = ids.slice(0, 31).map((_, i) => `full-list-review-${i}`);
  const baseline = (await anonymous.call("/api/collections")).body.length;
  try {
    await Books.insertMany(ids.map((id) => ({ _id: id, workId: id, title: `Fixture ${id}`, authors: [] })));
    await Bookmarks.insertMany(ids.map((book, i) => ({ _id: `full-list-bookmark-${i}`, user: owner, book, createdAt: new Date(2020, 0, i + 1) })));
    await Reviews.insertMany(reviewIds.map((_id, i) => ({ _id, user: owner, book: ids[i], rating: 4, text: "Older fixture review", createdAt: new Date(2020, 0, i + 1) })));
    await Collections.insertMany(shelves.map((_id, i) => ({ _id, user: owner, title: `Older shelf ${i}`, createdAt: new Date(2020, 0, i + 1) })));
    const profile = await anonymous.call(`/api/users/${owner}`);
    assert.equal(profile.status, 200); noPrivate(profile.body);
    assert.equal(profile.body.reviews.length, 31); assert.equal(profile.body.collections.length, 105); assert.equal(profile.body.bookmarks.length, 105);
    assert.ok(profile.body.reviews.some((r: any) => r._id === reviewIds[0]));
    assert.ok(profile.body.collections.some((c: any) => c._id === shelves[0]));
    assert.ok(profile.body.bookmarks.some((b: any) => b.workId === ids[0]));
    const bookmarks = await other.call("/api/bookmarks"); assert.equal(bookmarks.body.length, 105);
    const global = await anonymous.call("/api/collections"); assert.equal(global.body.length, baseline + 105);
    const home = await other.call("/api/home"); assert.equal(home.body.reviews.length, 12); assert.equal(home.body.collections.length, 8); assert.equal(home.body.personal.reviews.length, 6); assert.equal(home.body.personal.bookmarks.length, 6);
  } finally {
    await Reviews.deleteMany({ _id: { $in: reviewIds } }); await Collections.deleteMany({ _id: { $in: shelves } });
    await Bookmarks.deleteMany({ user: owner, book: { $in: ids } }); await Books.deleteMany({ _id: { $in: ids } });
  }
});

test("production cookies are secure and rejected database names are not seeded", async () => {
  await stop(); process.env.SERVER_ENV = "production"; await start();
  const productionClient = new Client();
  const response = await productionClient.call("/api/auth/signin", "POST", { username: "reader_demo", password: "ShelfDemo123!" }, { Origin: "http://localhost:3014", "X-Forwarded-Proto": "https" });
  assert.equal(response.status, 200); const cookie = response.headers.get("set-cookie") || "";
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /Secure/); assert.match(cookie, /SameSite=None/);
  assert.equal((await productionClient.call("/api/me")).status, 200);
  await stop(); await disconnectDatabase();
  await assert.rejects(connectDatabase(mongo.getUri("unrelated_database")), /isolated shelfcircle_final/);
  process.env.SERVER_ENV = "development"; await connectDatabase(); await start();
  assert.equal(await Users.countDocuments(), 4);
});
