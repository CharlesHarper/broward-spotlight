import { CITY_INFO } from '../data/cities';

const UA = 'BrowardSpotlight/1.0 (+https://browardspotlight.com/about; city photos with credit)';

/** A city's credited Wikimedia Commons photo at a standard width. Fetched once per size, then kept in R2. */
export async function getCityPhoto(env: { PHOTOS?: R2Bucket }, slug: string, asked = 1280): Promise<{ data: ArrayBuffer; type: string } | null> {
  const photo = CITY_INFO[slug]?.photo;
  if (!photo) return null;
  // Wikimedia's standard thumbnail steps. PNG photos are capped smaller because they don't compress like JPEGs.
  const w = [320, 640, 960, 1280].find((x) => x >= asked) ?? 1280;
  const width = /\.png$/i.test(photo.file) ? Math.min(w, 960) : w;
  const key = `city/${slug}-${photo.file.length}-${width}.img`;
  if (env.PHOTOS) {
    const obj = await env.PHOTOS.get(key);
    if (obj) return { data: await obj.arrayBuffer(), type: obj.httpMetadata?.contentType ?? 'image/jpeg' };
  }
  const src = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(photo.file)}?width=${width}`;
  const r = await fetch(src, { headers: { 'user-agent': UA }, redirect: 'follow' });
  const type = r.headers.get('content-type') ?? '';
  if (!r.ok || !type.startsWith('image/')) return null;
  const data = await r.arrayBuffer();
  if (env.PHOTOS) await env.PHOTOS.put(key, data, { httpMetadata: { contentType: type } });
  return { data, type };
}
