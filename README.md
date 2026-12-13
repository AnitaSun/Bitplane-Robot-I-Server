# Bitplane Robot I Server

A square music player for your desktop — an attempt to give music back
its presence as an object.

The album jacket sits on your screen as a square, the way a record sleeve
would sit on a shelf. No feed, no recommendations, no infinite list.
You pick an album, and it is simply there, playing.

Try it: https://bitplane.info/player/ (desktop browsers)

## Sources

- **Your computer** — local audio files, with album art, track order,
  shuffle and loop
- **Bandcamp** — search, mount an artist or album, play, and buy
- **YouTube / YouTube Music** — paste a URL or search
- **Apple Music** — sign in with your Apple ID and play from the catalog

## Side panels

Next to the square, a side panel shows what surrounds the music:
purchase links, artist information, discography, and more —
the digital equivalent of liner notes.

## Windows app

A native Windows shell (WPF + WebView2) wraps the web player and adds
window controls, a separate panel window, and Bandcamp sign-in:
[Bitplane Robot I Client Windows](https://github.com/AnitaSun/Bitplane-Robot-I-Client-Windows)

## Notes

- The UI is available in English, Spanish, Japanese, Korean and
  Simplified Chinese.
- Some features (artist info, Apple Music tokens, search relays) talk to
  a small server-side relay. API keys are not included in this repository.
- This is pre-1.0 software, built first for its author's own daily use.
