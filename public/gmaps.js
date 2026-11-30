// Google Maps helpers for Broward Spotlight: find a business's Google listing and read its live rating.
// Ratings are never saved; Google only allows keeping the place ID.
(function () {
  let loading = null;
  function load(key) {
    if (window.google && google.maps && google.maps.importLibrary) return Promise.resolve();
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      window.__bsGmReady = resolve;
      const s = document.createElement('script');
      s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&v=weekly&loading=async&libraries=places&callback=__bsGmReady';
      s.async = true;
      s.onerror = function () { reject(new Error('Google Maps did not load')); };
      document.head.appendChild(s);
      setTimeout(function () { reject(new Error('Google Maps timed out')); }, 12000);
    });
    return loading;
  }
  const STOP = ['the', 'and', 'of', 'inc', 'llc', 'corp', 'co', 'restaurant', 'cafe', 'bar', 'grill', 'services', 'service', 'company', 'at', 'in'];
  function words(s) { return (s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(function (w) { return w.length > 1 && STOP.indexOf(w) < 0; }); }
  // Same business? Most of the shorter name's words must appear in the other name.
  function sameName(a, b) {
    const x = words(a), y = words(b);
    if (!x.length || !y.length) return false;
    const small = x.length <= y.length ? x : y, big = x.length <= y.length ? y : x;
    const hit = small.filter(function (w) { return big.indexOf(w) >= 0; }).length;
    return hit >= Math.max(1, Math.ceil(small.length * 0.6));
  }
  async function find(key, query, name) {
    await load(key);
    const lib = await google.maps.importLibrary('places');
    const res = await lib.Place.searchByText({ textQuery: query, fields: ['id', 'displayName', 'formattedAddress'], maxResultCount: 3, region: 'us' });
    const hit = (res.places || []).find(function (p) { return /,\s*FL\b/.test(p.formattedAddress || '') && sameName(name, p.displayName); });
    return hit ? { id: hit.id, name: hit.displayName, address: hit.formattedAddress } : null;
  }
  async function rating(key, placeId) {
    await load(key);
    const lib = await google.maps.importLibrary('places');
    const place = new lib.Place({ id: placeId });
    await place.fetchFields({ fields: ['rating', 'userRatingCount', 'googleMapsURI'] });
    return { rating: place.rating, count: place.userRatingCount, url: place.googleMapsURI };
  }
  window.BSGoogle = { load: load, find: find, rating: rating };
})();
