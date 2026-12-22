/* Lake outlines and depth charts in the phone apps.

   The map reads tiles from the .pmtiles files a small piece at a time, with byte-range requests. The website's
   server answers those exactly. Inside the Android app the files come from the app's own built-in server, and
   every one of those piece-by-piece reads failed ("Failed to fetch"), so the zoomed-out map showed no lakes.

   In the apps the files are already on the phone, so read each file whole, once, the first time the map needs
   it (one quick local read, about 14 MB for lakes and 18 MB for depth), and cut every tile from that copy.
   The website keeps its piece-by-piece reads, so it still downloads only what is on screen. */
import { PMTiles } from 'pmtiles';

class WholeFileSource {
  constructor(url) { this.url = url; this.buf = null; }
  getKey() { return this.url; }
  async getBytes(offset, length) {
    if (!this.buf) {
      this.buf = fetch(this.url, { cache: 'no-store' }).then(r => {
        if (!r.ok) throw new Error('Bad response code: ' + r.status);
        return r.arrayBuffer();
      });
      // A failed read is tried again on the next tile instead of being remembered.
      this.buf.catch(() => { this.buf = null; });
    }
    const b = await this.buf;
    return { data: b.slice(offset, offset + length) };
  }
}

// Make the map's pmtiles:// addresses for these files read from a whole-file copy.
export function readWhole(protocol, urls) {
  for (const url of urls) protocol.add(new PMTiles(new WholeFileSource(url)));
}
