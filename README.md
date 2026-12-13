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
3. Tap **Import zip** and pick your `WebKaraoke.zip` (see below). It adds the **WebKaraoke** folder to internal storage, with your songs and soundfonts.
4. The app shows an address and QR code. Open the address on the TV browser, or tap **Karaoke screen on this device**.

**PIN lock:** tap **Set PIN** (bottom of the app) to make the app ask for a PIN when it opens, and after 30 seconds in the background. It doesn't affect TV screens or remotes. A forgotten PIN can only be cleared by clearing the app's data in Android settings (Settings → Apps → Web Karaoke → Storage).

**Updates:** the app checks GitHub for new releases and shows an **Update** banner. Allow "Install unknown apps" for Web Karaoke the first time.

The server keeps running in the background while its notification shows. Stop it from the notification or the app.
On an Android TV box the app shows up on the TV home screen and can be the screen itself.

To rebuild after changing the code: `npm run apk`. This needs JDK 17+ and the Android SDK, but not Gradle or internet.
The signing key is created once in `android/keystore/`. Keep it, because updates to an installed app must be signed with the same key.

## Copy everything to another phone in one zip

1. On the PC: `npm run zip -- "D:\path\to\WebKaraoke"`. This makes `WebKaraoke.zip` next to the folder (base pack, soundfonts, songs, backgrounds).
2. Get the zip onto the phone any way you like: USB cable, the Google Drive app, Bluetooth, a memory card.
3. In the app: **Import zip** and pick it. The zip holds the WebKaraoke folder itself, so it lands in internal storage ready to use; files already there are kept.

Or upload `WebKaraoke.zip` to Google Drive, share it with **Anyone with the link**, and paste that one link into **Download files**.

## Download files into the app (Google Drive)

The app's **Download files** button fills the WebKaraoke folder from Google Drive, so a new phone is ready
without your PC.

1. On the PC: `npm run drive -- "D:\path\to\WebKaraoke"`. This makes a `WebKaraoke-drive` folder next to it with
   everything to upload: `songs.pack`, `songs.idx`, your soundfonts, and one zip per folder (`songs.zip`, `bgv.zip`, `bgphoto.zip`…).
   Drive links don't keep folders, so the zips carry them.
2. Upload those files to Google Drive. Share each with **Anyone with the link** and paste the links into `links.txt` (one per line).
3. Upload `links.txt` too and share it the same way.
4. In the app: **Download files**, paste the link to `links.txt` (or all the file links), tap **Download**.

Only missing files download, zips already unpacked are skipped, and a stopped download resumes.
After changing files, run step 1 again and re-upload what changed; new files need their links added to `links.txt`.
To build the link into the app, put it in `android/res/values/strings.xml` (`download_source`) and run `npm run apk`.

Only upload files you have the right to share.

## Your karaoke folder

The zip from `npm run zip` holds this folder:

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
