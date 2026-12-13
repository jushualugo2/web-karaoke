# Web Karaoke

A browser karaoke player. It plays your own
`.kar` / `.mid` songs through an `.sf2` soundfont, and `.mp3` / video songs with `.lrc` lyrics.
It runs fully offline on your own computer.

## Start

Double-click **Start Karaoke.bat**, or run:

```
npm install
npm start
```

Then open http://localhost:8080 in **Chrome or Edge** (these remember your folder between visits).
To use a phone as a remote, connect it to the same Wi-Fi and scan the QR code on the screen
(or open the `/remote` address printed in the terminal).

## Android app (APK)

`WebKaraoke.apk` runs the whole thing on an Android phone or Android TV box. Install it and it's ready to go.

1. Copy `WebKaraoke.apk` to the phone and open it. Allow "Install unknown apps" for your file manager when asked.
2. Open **Web Karaoke**. The first time, it opens the file access screen: turn on "Allow access to manage all files" and go back.
3. The app creates the **WebKaraoke** folder in internal storage by itself. Put songs and an `.sf2`/`.sf3` soundfont in it.
4. The app shows an address and QR code. Open the address on the TV browser, or tap **Karaoke screen on this device**.

The server keeps running in the background while its notification shows. Stop it from the notification or the app.
On an Android TV box the app shows up on the TV home screen and can be the screen itself.

To rebuild after changing the code: `npm run apk`. This needs JDK 17+ and the Android SDK, but not Gradle or internet.
The signing key is created once in `android/keystore/`. Keep it, because updates to an installed app must be signed with the same key.

## Download files into the app

The app's **Download files** button fills the WebKaraoke folder from a link you host, so a new phone is ready
without copying anything by hand.

1. On the PC: `npm run filelist -- "D:\path\to\WebKaraoke"`. This writes `webkaraoke.txt` (the list of files) in that folder.
2. Upload the folder with its sub-folders and `webkaraoke.txt` to a web host that keeps paths
   (your own server, Cloudflare R2, a static site…). If your host gives every file its own link (Google Drive,
   Dropbox), add each link as a third column in `webkaraoke.txt`: `size<TAB>path<TAB>link`. Share links are turned into direct downloads.
3. In the app: **Download files**, paste the link to `webkaraoke.txt`, tap **Download**.

Only missing files download, and a stopped download resumes. To build the link into the app,
put it in `android/res/values/strings.xml` (`download_source`) and run `npm run apk`.

Only host files you have the right to share.

## Your karaoke folder

The Android app creates this for you:

```
WebKaraoke/
├── base/      songs.pack + songs.idx: the base songs (see below)
├── songs/     .kar .mid .rmi (MIDI karaoke), .mp3 .wav .mp4 (+ same-name .lrc for lyrics)
├── sound/     .sf2 soundfonts (needed for MIDI/KAR songs)
├── videos/    videos for the media player
├── mp3s/      music for the media player
├── bgv/       background videos; sub-folders become categories (bgv/Nature, bgv/Dance …)
├── bgphoto/   background photos for the slideshow
└── assets/    optional countdown_0.png … countdown_4.png
```

Song numbers come from the file name: `01234 - Title - Artist.kar`. Files without a number are
numbered automatically. If your files are named `Artist - Title`, change it in **Settings → Library**.

### Base song pack (tens of thousands of songs)

Thousands of small files are slow to copy and slow for a phone to list. Pack them on a PC once:

```
npm run pack-songs -- "D:\Midis"
```

This writes `D:\WebKaraoke\base\songs.pack` (every song compressed on its own, about a quarter of
the size) and `songs.idx` (the song list). Copy the `base` folder into the phone's `WebKaraoke`
folder. The app reads the list at start, and each song is sent still compressed and unpacked by
the screen's browser, so the phone does almost no work.

Additional songs go in `songs/`, or in any folder set as **Additional songs folder** in the
Android app (on a PC server: `node server.js <song folder> <additional folder>`). An
additional song numbered like a base song replaces it; songs without a number are numbered after
the base songs. Run the pack tool again only when the base set changes.

## Controls (keyboard / TV remote)

| Key | Action |
| --- | --- |
| `0`–`9` then `Enter` | Reserve a song by number (`Shift+Enter` = reserve as next song) |
| `S` | Search songs (`Enter` reserve, `P` reserve as next song, `→` play now) |
| `Q` / `M` / `O` / `R` | Queue / Media player / Settings / Phone remote |
| `Space` | Play / pause |
| `N` | Next song |
| `-` / `+` | Key down / up (MIDI/KAR songs) |
| `[` / `]` | Slower / faster |
| `F` | Full screen |
| Arrows, `Enter`, `Esc` | Move around the on-screen controls (D-pad) |

## Notes

- **No built-in songs.** Songs come only from your own folder. The app does not download the Android app's prebuilt song pack.
- **Key change works on MIDI/KAR songs only.** Tempo works on all songs.
- **Development:** `npm run build` re-bundles the synthesizer ([spessasynth_lib](https://github.com/spessasus/spessasynth_lib), Apache-2.0) into `public/vendor`.
