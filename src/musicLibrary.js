// Nova's built-in music library.
//
// Trimmed to just the user's own uploaded tracks, per request — the
// synthesized instrumental catalog that used to live here has been removed.
//
// These four are real Lana Del Rey recordings the user uploaded from their
// own files. They're commercial copyrighted audio with no license attached
// to this project — fine to run locally for personal use, but this repo
// shouldn't be pushed to a public GitHub / deployed live with these files
// bundled in, since that would be redistributing them without rights.
// Worth pulling this block (and the four files under
// public/audio/tracks/) back out before this project goes public.
const TRACKS = [
  { id: 'high-by-the-beach', title: 'High by the Beach', artist: 'Lana Del Rey', mood: 'Dream Pop', color: '#2a1830', url: '/audio/tracks/high-by-the-beach.mp3', duration: 260 },
  { id: 'without-you', title: 'Without You', artist: 'Lana Del Rey', mood: 'Dream Pop', color: '#301a24', url: '/audio/tracks/without-you.mp3', duration: 222 },
  { id: 'la-la-la', title: 'La La La', artist: 'Lana Del Rey', mood: 'Dream Pop', color: '#241a30', url: '/audio/tracks/la-la-la.mp3', duration: 186 },
  { id: 'young-lana', title: 'Young', artist: 'Lana Del Rey', mood: 'Dream Pop', color: '#301a1a', url: '/audio/tracks/young-lana.mp3', duration: 269 },
];

const BY_ID = new Map(TRACKS.map((t) => [t.id, t]));

function searchTracks(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return TRACKS;
  return TRACKS.filter((t) =>
    t.title.toLowerCase().includes(q) ||
    t.artist.toLowerCase().includes(q) ||
    t.mood.toLowerCase().includes(q)
  );
}

module.exports = { TRACKS, getTrack: (id) => BY_ID.get(id) || null, searchTracks };
