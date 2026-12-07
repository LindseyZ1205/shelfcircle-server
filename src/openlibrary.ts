import { HttpError } from "./security";
import type { Book } from "./models";
export type BookData = Omit<Book, "updatedAt">;
export interface BookProvider { search(query: string): Promise<{ docs: BookData[]; numFound: number }>; details(workId: string): Promise<BookData>; }
export function workId(value: string) { if (!/^OL\d+W$/.test(value)) throw new HttpError(400, "Invalid Open Library work ID"); return value; }
const cover = (id: unknown) => typeof id === "number" && Number.isInteger(id) && id > 0 ? `https://covers.openlibrary.org/b/id/${id}-M.jpg` : "";
export function openLibraryProvider(): BookProvider {
  const cache = new Map<string, { until: number; value: unknown }>();
  const known = new Map<string, BookData>();
  let queue: Promise<unknown> = Promise.resolve(), lastStart = 0;
  const json = async (path: string): Promise<Record<string, unknown>> => {
    const cached = cache.get(path); if (cached && cached.until > Date.now()) return cached.value as Record<string, unknown>;
    const task = queue.catch(() => undefined).then(async () => {
      const found = cache.get(path); if (found && found.until > Date.now()) return found.value as Record<string, unknown>;
      for (let attempt = 0; attempt < 2; attempt++) {
        const wait = Math.max(0, 1100 - (Date.now() - lastStart));
        if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
        lastStart = Date.now();
        let response: Response;
        try { response = await fetch(`https://openlibrary.org${path}`, { headers: { Accept: "application/json", "User-Agent": "ShelfCircle-Classroom/1.0" }, signal: AbortSignal.timeout(10000), redirect: "error" }); }
        catch { if (!attempt) continue; throw new HttpError(503, "Open Library is temporarily unavailable. Please try again."); }
        if (response.status === 404) throw new HttpError(404, "This book was not found on Open Library");
        if (!response.ok) { if (!attempt && (response.status === 429 || response.status >= 500)) continue; throw new HttpError(503, "Open Library is busy. Please try again shortly."); }
        const raw = await response.text();
        if (raw.length > 2000000) throw new HttpError(502, "Open Library returned too much data");
        let value: unknown; try { value = JSON.parse(raw); } catch { throw new HttpError(502, "Open Library returned an invalid response"); }
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(502, "Invalid book response");
        if (cache.size > 200) cache.delete(cache.keys().next().value!);
        cache.set(path, { until: Date.now() + 300000, value }); return value as Record<string, unknown>;
      }
      throw new HttpError(503, "Open Library is unavailable");
    });
    queue = task; return task;
  };
  return {
    async search(query) {
      const data = await json(`/search.json?${new URLSearchParams({ q: query, limit: "12", fields: "key,title,author_name,cover_i,first_publish_year" })}`);
      const docs: BookData[] = [];
      for (const raw of Array.isArray(data.docs) ? data.docs : []) {
        if (!raw || typeof raw !== "object") continue;
        const row = raw as Record<string, unknown>, id = typeof row.key === "string" ? row.key.replace(/^\/works\//, "") : "";
        if (!/^OL\d+W$/.test(id) || typeof row.title !== "string") continue;
        const book: BookData = { _id: id, workId: id, title: row.title,
          authors: Array.isArray(row.author_name) ? row.author_name.filter((name): name is string => typeof name === "string") : [],
          coverUrl: cover(row.cover_i), firstPublishYear: typeof row.first_publish_year === "number" ? row.first_publish_year : null,
          description: "", sourceUrl: `https://openlibrary.org/works/${id}` };
        known.set(id, book); docs.push(book);
      }
      if (known.size > 500) known.clear();
      return { docs, numFound: typeof data.numFound === "number" ? data.numFound : docs.length };
    },
    async details(id) {
      workId(id);
      const data = await json(`/works/${id}.json`), old = known.get(id);
      if (typeof data.title !== "string") throw new HttpError(502, "This book has no title");
      const description = typeof data.description === "string" ? data.description : data.description && typeof data.description === "object" && "value" in data.description && typeof data.description.value === "string" ? data.description.value : "";
      const result: BookData = { _id: id, workId: id, title: data.title, authors: old?.authors || [], description: description.slice(0, 20000),
        coverUrl: cover(Array.isArray(data.covers) ? data.covers[0] : undefined) || old?.coverUrl || "",
        firstPublishYear: old?.firstPublishYear || null, sourceUrl: `https://openlibrary.org/works/${id}` };
      known.set(id, result); return result;
    },
  };
}
