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

`WebKaraoke.apk` runs the whole thing on an Android phone or Android TV box. You don't need Termux.

1. Copy `WebKaraoke.apk` to the phone and open it. Allow "Install unknown apps" for your file manager when asked.
2. Open **Web Karaoke**, tap **Allow access to files**, and turn on "Allow access to manage all files".
3. Tap **Create the WebKaraoke folder**, then put songs and an `.sf2` soundfont in it.
4. The app shows an address and QR code. Open the address on the TV browser, or tap **Karaoke screen on this device**.

The server keeps running in the background while its notification shows. Stop it from the notification or the app.
On an Android TV box the app shows up on the TV home screen and can be the screen itself.

To rebuild after changing the code: `npm run apk`. This needs JDK 17+ and the Android SDK, but not Gradle or internet.
The signing key is created once in `android/keystore/`. Keep it, because updates to an installed app must be signed with the same key.

## Use an Android phone as the server (Termux)

The phone keeps the songs and runs the server. The TV, laptop or tablet opens the karaoke
screen in its browser. Other phones can join as remotes.

**One-time setup on the phone**

1. Install **Termux** from F-Droid (https://f-droid.org/packages/com.termux/). The Play Store version is out of date.
2. In Termux run:
   ```
   pkg update
   pkg install nodejs unzip
   termux-setup-storage
   ```
   Allow the storage permission when Android asks.
3. On the PC run `npm run pack-phone`, then copy `web-karaoke-phone.zip` to the phone's **Download** folder.
4. In Termux:
   ```
   unzip -o ~/storage/shared/Download/web-karaoke-phone.zip -d ~/web-karaoke
   ```
5. Put your songs in a folder called **WebKaraoke** in the phone's internal storage (same layout as below).

**Every time**

```
bash ~/web-karaoke/start-phone.sh
```

Termux prints addresses such as `http://192.168.1.23:8080`. Open that on the TV or laptop browser, on the
same Wi-Fi. If the phone shares its own hotspot, the TV joins the hotspot and the address is usually
`http://192.168.43.1:8080` or similar. If the songs are somewhere else, add the path:
`bash ~/web-karaoke/start-phone.sh /sdcard/Music/Karaoke`.

Notes for this setup:

- Plain `http://` addresses (anything except `localhost`) use a backup MIDI synthesizer that runs in the page.
  It sounds the same, but on a slow TV box very busy songs may crackle.
- The **live camera** background needs `localhost` or `https://`, so it does not work from the phone's address.
- Keep Termux open, or keep its notification on, while singing.

## Your karaoke folder

Same layout as the Android app:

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
