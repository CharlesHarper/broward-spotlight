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
  // Pembroke Pines: the city's website turns our automatic reader away, so its calendar is read by hand.
  {
    city: 'pembroke-pines',
    title: 'My Gym Open House',
    url: 'https://www.ppines.com/Calendar.aspx?EID=8455',
    source: 'City of Pembroke Pines',
    location: 'Dream Park Community Center\n1700 NW 160 Ave., Pembroke Pines, FL 33026',
    starts: '2027-01-05 16:00', ends: '2027-01-05 17:00',
    when: '4:00 PM - 5:00 PM',
    checked: '2027-01-01',
  },
  {
    city: 'pembroke-pines',
    title: 'Sunset Yoga on the Green',
    url: 'https://www.ppines.com/Calendar.aspx?EID=8430',
    source: 'City of Pembroke Pines',
    location: 'Pembroke Lakes Golf Course\n10500 Taft St., Pembroke Pines, FL 33026',
    starts: '2027-01-06 18:00', ends: '2027-01-06 23:59',
    when: 'Starts 6:00 PM',
    checked: '2027-01-01',
  },
  {
    city: 'pembroke-pines',
    title: 'Studio Saturday: Exploring Collage and Mixed Media',
    url: 'https://www.ppines.com/Calendar.aspx?EID=8443',
    source: 'City of Pembroke Pines',
    location: '1101 Poinciana Drive, Pembroke Pines, FL 33026',
    starts: '2027-01-09 11:00', ends: '2027-01-09 13:00',
    when: '11:00 AM - 1:00 PM',
    checked: '2027-01-01',
  },
  {
    city: 'pembroke-pines',
    title: "Tax Collector's Office is in Your Neighborhood",
    url: 'https://www.ppines.com/Calendar.aspx?EID=7425',
    source: 'City of Pembroke Pines',
    location: '601 City Center Way, Pembroke Pines, FL 33025',
    starts: '2027-01-11 10:00', ends: '2027-01-11 14:00',
    when: '10:00 AM - 2:00 PM',
    checked: '2027-01-01',
  },
  {
    city: 'pembroke-pines',
    title: 'Martin Luther King Jr. Parade and Festivities',
    url: 'https://www.ppines.com/Calendar.aspx?EID=8402',
    source: 'City of Pembroke Pines',
    location: 'The Charles F. Dodge City Center\n601 City Center Way, Pembroke Pines, FL 33025',
    starts: '2027-01-18 09:00', ends: '2027-01-18 12:30',
    when: 'Parade 9:00 AM, festivities 10:00 AM - 12:30 PM · Free',
    checked: '2027-01-01',
  },
  {
    city: 'pembroke-pines',
    title: 'Neon Nine: Glow Golf Tournament',
    url: 'https://www.ppines.com/Calendar.aspx?EID=8429',
    source: 'City of Pembroke Pines',
    location: 'Pembroke Lakes Golf & Tennis Center\n10500 Taft St., Pembroke Pines, FL 33026',
    starts: '2027-01-22 17:30', ends: '2027-01-22 23:59',
    when: 'Check-in 5:30 PM',
    checked: '2027-01-01',
  },
];
