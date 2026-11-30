import type { APIRoute } from 'astro';

// Short "leave us a review" address for cards, texts and QR codes: opens the listing with the review form ready.
export const GET: APIRoute = ({ params, redirect }) => {
  const slug = String(params.slug ?? '').toLowerCase();
  if (!/^[a-z0-9-]{2,140}$/.test(slug)) return redirect('/', 302);
  return redirect(`/business/${slug}?review=1#write-review`, 302);
};
