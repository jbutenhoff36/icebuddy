/* Byte-range reads for the .pmtiles files (lake outlines and depth charts) that also work in the phone apps.

   The website's server sends just the bytes each tile needs. The Android app's built-in server (Capacitor)
   answers the same request with "206 Partial Content" but sends the whole file from its first byte, so every
   tile got the start of the file instead of its own data. No lake outlines or depth lines drew in the app;
   only the report dots did.

   This source asks for a byte range as usual. If the reply is longer than asked, the server ignored the
   range: keep that whole file in memory once (it is on the phone, so this is one quick local read) and cut
   every later read from it. Servers that honor ranges, like the website's, behave exactly as before. */
import { FetchSource } from 'pmtiles';

export class RangeSafeSource {
  constructor(url) {
    this.url = url;
    this.fetcher = new FetchSource(url);
    this.whole = null; // Promise<ArrayBuffer> once we know ranges aren't honored
  }

  getKey() { return this.url; }

  loadWhole(first) {
    this.whole = first ? Promise.resolve(first)
      : fetch(this.url).then(r => { if (!r.ok) throw new Error('Bad response code: ' + r.status); return r.arrayBuffer(); });
    // A failed read is tried again on the next tile instead of being remembered.
    this.whole.catch(() => { this.whole = null; });
    return this.whole;
  }

  async getBytes(offset, length, signal, etag) {
    if (!this.whole) {
      let res;
      try {
        res = await this.fetcher.getBytes(offset, length, signal, etag);
      } catch (e) {
        // FetchSource refuses a plain 200 with the whole file; anything else (offline, aborted) is a real error.
        if (!/Byte Serving/.test(String(e?.message))) throw e;
      }
      if (res && res.data.byteLength <= length) return res;
      // Too long: a reply that starts at byte 0 and runs past the request is the whole file already.
      await this.loadWhole(res && offset === 0 ? res.data : null);
    }
    const buf = await this.whole;
    return { data: buf.slice(offset, offset + length) };
  }
}
