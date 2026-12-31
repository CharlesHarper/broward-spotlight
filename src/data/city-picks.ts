/**
 * Hand-checked events for a city's own page, for when the city's website publishes no feed our reader can use
 * (Fort Lauderdale's calendar has no RSS). Every entry was read on the city's own listing or the organizer's page on the
 * `checked` date, and links there. Past entries drop off the site by themselves; delete them here when convenient.
 * Holiday events belong in holiday-picks.ts instead: those show on the city's page too.
 */
export interface CityPick {
  city: string;
  title: string;
  /** The city's or organizer's page for the event. */
  url: string;
  /** Who lists it, shown as the organizer. */
  source: string;
  location: string;
  /** Local start and end, "YYYY-MM-DD HH:MM". */
  starts: string;
  ends?: string;
  /** The times in a few words, as the source gives them, plus "Free" where the source says so. */
  when: string;
  checked: string;
}

export const CITY_PICKS: CityPick[] = [
  {
    city: 'fort-lauderdale',
    title: 'Sunday Drive Las Olas car show',
    url: 'https://www.fortlauderdale.gov/Explore-FTL/Event-Calendar/Sunday-Drive-Las-Olas',
    source: 'City of Fort Lauderdale',
    location: 'East Las Olas Boulevard, SE 6th Avenue to SE 11th Avenue\nFort Lauderdale, FL',
    starts: '2027-01-17 11:00', ends: '2027-01-17 17:00',
    when: '11:00 AM - 5:00 PM · Free',
    checked: '2026-12-31',
  },
];
