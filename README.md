# ShelfCircle API

A new full-stack reading community for the CS5610 open-ended final project. Readers discover books and share reviews, curators build reading collections, and moderators manage community content. This repository is the Express + TypeScript backend; it does not reuse the Kambaz assignment service or database.

## Run

Requires Node 22 or newer and MongoDB. Run `npm ci`, copy `.env.example` to `.env`, enter a MongoDB URI ending in **shelfcircle_final**, then run `npm start`. The default port is 4001. Health endpoints: `/api/health`, `/health`.

Environment variables:

- `DATABASE_CONNECTION_STRING`: MongoDB URI for the isolated `shelfcircle_final` database.
- `SESSION_SECRET`: stable random secret, at least 32 characters in production.
- `CLIENT_URL`: exact frontend origin; comma-separated origins are supported. Local default: `http://localhost:3014`.
- `PORT`: API port; Render supplies this automatically.
- `NODE_ENV=production` or `SERVER_ENV=production`: secure cookies, SameSite=None, reverse proxy support.

Credentials and `.env` files are ignored by Git. Never add real private information to the publicly shared classroom demo accounts. Hosted browser sessions require the frontend to send credentials and permit the API's cross-site cookie.

## Demo accounts

All three are fictional classroom accounts, password `ShelfDemo123!`:

| Username | Role | Distinct stored profile attribute |
| --- | --- | --- |
| reader_demo | READER | readingGoal |
| curator_demo | CURATOR | specialty |
| moderator_demo | MODERATOR | moderationFocus |

New accounts choose Reader or Curator. Moderator registration is not publicly available. A one-time seed creates these users, one labeled demonstration review/collection, and the Open Library book `OL66554W` (Pride and Prejudice). A seed marker prevents deleted demonstration content from reappearing at every restart. Existing user data is never reset.

## Data model

`ReaderProfile`, `CuratorProfile`, and `ModeratorProfile` are distinct Mongoose discriminator models in the common users collection. Each has its own schema attribute, plus shared username, displayName, bio, private email/phone and salted scrypt password hash. Usernames and roles cannot be changed through profile editing.

The three main domain models are Book, Review and Collection. User → Review and Book → Review are one-to-many relationships. Bookmark links User ↔ Book; CollectionItem links Collection ↔ Book. Compound unique indexes prevent duplicate bookmarks/memberships. A user may write one review per book. Deleting a collection removes its memberships. ModerationAction stores who removed content, the required reason and the target identity.

Book data comes from the live Open Library Search and Works APIs. A saved MongoDB book snapshot links local reviews, bookmarks and collections. Remote search results are never presented as local search. Upstream requests use an allowlisted host/work-ID pattern, ten-second timeouts, one retry, five-minute in-memory caching and a serial queue of at most one request per 1.1 seconds. Direct work records sometimes lack author names or publication year; previously saved/search metadata is preserved where available. External downtime produces an explicit error.

## API

Responses are JSON; errors contain `message`. Authenticated requests use the `shelfcircle.sid` cookie.

| Area | Routes |
| --- | --- |
| Authentication | POST `/api/auth/register`, `/api/auth/signin`, `/api/auth/signout` |
| Own private profile | GET/PUT `/api/me` |
| Public profile and related content | GET `/api/users/:id` |
| Public home | GET `/api/home` (includes personal recent activity only if signed in) |
| Remote book search | GET `/api/books/search?q=...` |
| Remote details + local reviews/collections | GET `/api/books/:workId` |
| Reviews | POST `/api/reviews`; PUT/DELETE `/api/reviews/:id` |
| Bookmarks | GET/POST `/api/bookmarks`; DELETE `/api/bookmarks/:workId` |
| Collections | GET/POST `/api/collections`; GET/PUT/DELETE `/api/collections/:id` |
| Collection membership | POST `/api/collections/:id/books`; DELETE `/api/collections/:id/books/:workId` |
| Moderation queue/audit | GET `/api/moderation` |
| Moderator removal (JSON `{reason}` required) | DELETE `/api/moderation/reviews/:id`, `/api/moderation/collections/:id` |

Review input: `{workId, rating:1..5, text}`. Collection input: `{title, description}`. Bookmark and collection-item input: `{workId}`. Only curators manage their own collections; only review owners edit/delete their own reviews. Moderator removal uses separate protected routes. Public profile/content responses explicitly omit password hashes, emails and phone numbers. Plain-text user content is rendered as text by the frontend.

## Validation

`npm run typecheck` and `npm test` run the TypeScript check and real MongoDB integration suite. Tests start an ephemeral MongoDB process with a dedicated test database; they do not load `.env` or change the deployed data. They exercise all three roles, privacy, immutable identity, ownership, Mongo persistence and durable sessions across restart, join uniqueness/cleanup, moderator audit, invalid input, origin checks, secure production cookies, and the isolated-database guard. The injected deterministic remote provider isolates these integration tests from Open Library; deployed search uses the live provider.

## Scope and limits

This is a classroom project, not an account-verification service. It has no email confirmation or password reset. The public demonstration credentials are intentionally shared, so their content can change. Mongo sessions are durable, but upstream cache and login throttling are per server process. Public profiles return all related reviews, collections and bookmarks. The signed-in bookmarks page and global collections list also return all matching records, so older content remains reachable. Home intentionally shows recent activity only (12 reviews/8 collections globally and 6 items per personal activity list). The moderation queue shows the latest 100 entries per category. For a larger deployment, complete lists should gain explicit pagination instead of silently truncating content. The project was developed with AI assistance and should be reviewed and explained by its student owner.
