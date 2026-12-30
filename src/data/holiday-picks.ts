/**
 * Hand-checked holiday events that are not on a city's own calendar: venue parties, museum events, festivals run by
 * someone other than a city. Every entry was read on the organizer's or the venue's own page (or the county tourism
 * bureau's listing of it) on the `checked` date, and links there. Nothing is taken from social media posts.
 * City-run events that are on a city calendar show up on the guide by themselves and don't need an entry here.
 */
export interface HolidayPick {
  holiday: string;
  /** The year of the holiday itself (New Year's Eve 2026 is Dec 31, 2026). */
  year: number;
  group: 'fireworks' | 'countdown' | 'kids' | 'music';
  title: string;
  /** City slug, for the link to the city's page. */
  city: string;
  venue: string;
  address?: string;
  /** Local start and end, "YYYY-MM-DD HH:MM". */
  starts: string;
  ends?: string;
  /** The times in words, exactly as the source gives them. */
  when: string;
  free: boolean;
  /** What it costs, in a few words. */
  cost: string;
  details: string;
  /** Where the details were read, and where to check them. */
  links: { label: string; url: string }[];
  checked: string;
}

export const PICKS: HolidayPick[] = [
  {
    holiday: 'new-years-eve', year: 2026, group: 'fireworks',
    title: "Miramar New Year's Eve Celebration and midnight fireworks",
    city: 'miramar', venue: 'Miramar Regional Park, baseball field', address: '16801 Miramar Parkway, Miramar, FL 33027',
    starts: '2026-12-31 22:00',
    when: 'Gates open 8 PM. Program 10 PM to midnight. Fireworks at midnight.',
    free: true, cost: 'Free admission. Parking $10 per vehicle.',
    details: "The fifth annual celebration hosted by Miramar Commissioner Maxwell B. Chambers, with a ball drop and a fireworks display at midnight. Bring lawn chairs or blankets; it goes on rain or shine. Advance registration is encouraged.",
    links: [
      { label: 'Register (Eventbrite)', url: 'https://www.eventbrite.com/e/miramar-new-years-eve-countdown-to-2027-tickets-2000183256965' },
      { label: "The city's announcement, in Caribbean National Weekly", url: 'https://www.caribbeannationalweekly.com/posts/city-of-miramar-to-welcome-2027-with-free-new-years-eve-celebration-and-midnight-fireworks' },
    ],
    checked: '2026-12-30',
  },
  {
    holiday: 'new-years-eve', year: 2026, group: 'kids',
    title: "Miramar New Year's Eve Children's Ball Drop",
    city: 'miramar', venue: 'Miramar Regional Park, baseball field', address: '16801 Miramar Parkway, Miramar, FL 33027',
    starts: '2026-12-31 15:00', ends: '2026-12-31 18:00',
    when: 'Gates open 2 PM. 3 PM to 6 PM.',
    free: true, cost: 'Free admission. Parking $10 per vehicle.',
    details: 'An afternoon countdown for children at the same field as the night celebration. One parking payment covers the whole day: keep your proof of payment if you plan to come back for the fireworks.',
    links: [{ label: "The city's announcement, in Caribbean National Weekly", url: 'https://www.caribbeannationalweekly.com/posts/city-of-miramar-to-welcome-2027-with-free-new-years-eve-celebration-and-midnight-fireworks' }],
    checked: '2026-12-30',
  },
  {
    holiday: 'new-years-eve', year: 2026, group: 'countdown',
    title: 'Fort Lauderdale Orange Bowl Downtown Countdown',
    city: 'fort-lauderdale', venue: 'Downtown Fort Lauderdale', address: 'SW 2nd Street and SW 5th Avenue, Fort Lauderdale, FL',
    starts: '2026-12-31 16:30', ends: '2027-01-01 01:00',
    when: '4:30 PM to 1 AM. Lighted anchor drop at midnight.',
    free: true, cost: 'Free street festival.',
    details: "The city's street festival starts with bounce houses, inflatables, face painting, games and an early countdown for kids, then turns to live music after dark and ends with the lighted anchor dropping at midnight. SW 2nd Street between SW 5th and SW 1st avenues is closed to cars from 7 AM on Dec. 31 until 9 AM on Jan. 1.",
    links: [{ label: 'City of Fort Lauderdale', url: 'https://www.parks.fortlauderdale.gov/special-events/special-events/downtown-countdown' }],
    checked: '2026-12-30',
  },
  {
    holiday: 'new-years-eve', year: 2026, group: 'countdown',
    title: 'Rocking New Year 2027 street party at Plantation Walk',
    city: 'plantation', venue: 'Plantation Walk', address: '321 N. University Drive, Plantation, FL 33324',
    starts: '2026-12-31 20:00', ends: '2027-01-01 01:00',
    when: '8 PM to 1 AM.',
    free: true, cost: 'Free admission.',
    details: 'A street party at Plantation Walk. The organizer lists it as free admission, with registration on Eventbrite.',
    links: [
      { label: 'Plantation Walk events', url: 'https://plantationwalk.com/events/' },
      { label: 'Register (Eventbrite)', url: 'https://www.eventbrite.com/e/rocking-new-year-2027-street-party-at-plantation-walk-free-admission-tickets-2000456842266' },
    ],
    checked: '2026-12-30',
  },
  {
    holiday: 'new-years-eve', year: 2026, group: 'kids',
    title: "Kids' Happy Noon Year's Eve Party at Plantation Walk",
    city: 'plantation', venue: 'Plantation Walk', address: '321 N. University Drive, Plantation, FL 33324',
    starts: '2026-12-31 11:30', ends: '2026-12-31 13:00',
    when: '11:30 AM to 1 PM.',
    free: true, cost: 'Free.',
    details: "A midday New Year's countdown for kids. Open to the public, with free registration on Eventbrite.",
    links: [
      { label: 'Plantation Walk events', url: 'https://plantationwalk.com/events/' },
      { label: 'Register (Eventbrite)', url: 'https://www.eventbrite.com/e/kids-happy-noon-years-eve-party-at-plantation-walk-public-welcome-tickets-2000446387997' },
    ],
    checked: '2026-12-30',
  },
  {
    holiday: 'new-years-eve', year: 2026, group: 'kids',
    title: "Noon Year's Eve at the Museum of Discovery and Science",
    city: 'fort-lauderdale', venue: 'Museum of Discovery and Science', address: '401 SW 2nd Street, Fort Lauderdale, FL 33312',
    starts: '2026-12-31 10:00', ends: '2026-12-31 17:00',
    when: '10 AM to 5 PM. Ball drop at noon.',
    free: false, cost: 'Included with museum admission.',
    details: "Music, dance-offs, hands-on science experiments, make-your-own party gear, a bubble-wrap dance floor and a countdown to a ball drop at noon. The museum's street is part of the Downtown Countdown road closure that day, so allow extra time to park.",
    links: [{ label: 'Museum of Discovery and Science', url: 'https://mods.org/event/2026noon-years-eve/' }],
    checked: '2026-12-30',
  },
  {
    holiday: 'new-years-eve', year: 2026, group: 'music',
    title: 'Cheers to 2027! at Lucky Fish',
    city: 'dania-beach', venue: 'Lucky Fish', address: '65 N. Beach Road, Dania Beach, FL 33004',
    starts: '2026-12-31 17:00', ends: '2027-01-01 01:00',
    when: 'Live music 5 PM to 8 PM and 9 PM to 12:15 AM. Open until 1 AM.',
    free: true, cost: 'Free admission.',
    details: "Live music by the beach, the chef's featured dishes and a toast at midnight.",
    links: [{ label: 'Visit Lauderdale listing', url: 'https://www.visitlauderdale.com/event/cheers-to-2027!/48942/' }],
    checked: '2026-12-30',
  },
  {
    holiday: 'new-years-eve', year: 2026, group: 'music',
    title: 'Ring in 2027 at The Cove',
    city: 'deerfield-beach', venue: 'The Cove waterfront restaurant and tiki bar', address: '1754 SE 3rd Court, Deerfield Beach, FL 33441',
    starts: '2026-12-31 21:00', ends: '2027-01-01 01:00',
    when: 'Party on the dock with a DJ, 9 PM to 1 AM.',
    free: true, cost: 'No cover charge. Food and drinks for purchase.',
    details: 'Dancing on the dock by the water, party favors and a complimentary bubbly toast at midnight.',
    links: [{ label: 'Visit Lauderdale listing', url: 'https://www.visitlauderdale.com/event/ring-in-2027-at-the-cove/48648/' }],
    checked: '2026-12-30',
  },
  {
    holiday: 'new-years-eve', year: 2026, group: 'music',
    title: 'Frankie Negrón at Seminole Classic Casino',
    city: 'hollywood', venue: 'Seminole Classic Casino, Stage Bar', address: '4150 N. State Road 7, Hollywood, FL 33021',
    starts: '2026-12-31 23:00',
    when: '11 PM.',
    free: true, cost: 'Free admission. Ages 21 and up.',
    details: "Frankie Negrón performs at the casino's Stage Bar on New Year's Eve. The casino lists it as free admission, for guests 21 and older.",
    links: [{ label: 'Seminole Classic Casino', url: 'https://casino.hardrock.com/classic/entertainment/frankie-negron' }],
    checked: '2026-12-30',
  },
];
