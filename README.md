# Web Karaoke

A browser karaoke player. It plays your own
`.kar` / `.mid` songs through an `.sf2` soundfont, and `.mp3` / video songs with `.lrc` lyrics.
It runs fully offline on your own computer. YouTube search is optional and needs internet.

## Start

Double-click **Start Karaoke.bat**, or run:

```
npm install
npm start
```

Then open http://localhost:8080 in **Chrome or Edge** (these remember your folder between visits).
To use a phone as a remote, connect it to the same Wi-Fi and scan the QR code at the top right of the screen
(or open the `/remote` address printed in the terminal).

## Android app (APK)

`WebKaraoke.apk` runs the whole thing on an Android phone or Android TV box. Install it and it's ready to go.

1. Copy `WebKaraoke.apk` to the phone and open it. Allow "Install unknown apps" for your file manager when asked.
2. Open **Web Karaoke**. The first time, it opens the file access screen: turn on "Allow access to manage all files" and go back.
3. Tap **Import zip** and pick your `WebKaraoke.zip` (see below). It adds the **WebKaraoke** folder to internal storage, with your songs and soundfonts.
4. The app shows an address and QR code. Open the address on the TV browser, or tap **Sing here** to use the phone itself.

**Access password:** `npm run access-password` sets a password a fresh install must enter before the app does anything
(no server, no screens). Only a salted hash goes into the app. Rebuild with `npm run apk` after setting it.
Phones stay unlocked once the password is entered, also through updates. `npm run access-password -- --off` removes it.

**PIN lock:** tap **Set PIN** (bottom of the app) to make the app ask for a PIN when it opens, and after 30 seconds in the background. It doesn't affect TV screens or remotes. A forgotten PIN can only be cleared by clearing the app's data in Android settings (Settings → Apps → Web Karaoke → Storage).

**Loading screen:** the karaoke screen shows "Getting ready, please wait…" with a progress bar until the songs and the sound are ready. The first time on a TV or laptop takes longest, because the soundfont comes over Wi-Fi; after that it is kept in that browser.

**Updates:** the app checks GitHub for new releases and shows an **Update** banner. Allow "Install unknown apps" for Web Karaoke the first time.

The server keeps running in the background while its notification shows. Stop it from the notification or the app.
On an Android TV box the app shows up on the TV home screen and can be the screen itself.

### Smart TVs and old browsers

The karaoke screen needs **Chrome 80 or newer** (2020), or a browser built on it. On the TV, type the address the app shows
and nothing after it, for example `http://192.168.1.5:8080`.

| TV | Too old | Should work |
|---|---|---|
| Samsung (Tizen) | 2021 and older | 2022 and newer |
| LG (webOS) | 2021 and older | 2022 and newer |

**Slow screens:** when the page opens, it checks the browser and picks the best options by itself. The sound is made in a thread of its own, a little ahead, so a busy page doesn't make it stutter. A slow TV or touch board gets a lighter picture: a smaller background, no blur and calmer lyrics. The app shows what was picked under **Remote → Controls → Settings → Karaoke screen**.

**Sound on a TV:** a TV has little memory, so it doesn't load the whole soundfont. Each song first gets only the instruments it needs, which takes a few seconds. The sound is the same. Any other screen does this too when the whole soundfont doesn't fit. It needs a normal `.sf2` file (not `.sf3`).

The APK can't be installed on Samsung or LG TVs. If the TV's browser is too old, plug in an Android TV box with the app,
connect a laptop with an HDMI cable, or mirror the phone's screen.

A small mistake in the address (`/Remote`, `/remote/`) still opens the right page, and other addresses show a page with both links.
If the TV shows a different "404 not found" page, it reached another device, such as the Wi-Fi router: check the numbers and the `:8080`.

To rebuild after changing the code: `npm run apk`. This needs JDK 17+ and the Android SDK, but not Gradle or internet.
The signing key is created once in `android/keystore/`. Keep it, because updates to an installed app must be signed with the same key.

## Copy everything to another phone in one zip

1. On the PC: `npm run zip -- "D:\path\to\WebKaraoke"`. This makes `WebKaraoke.zip` next to the folder (base pack, soundfonts, songs, backgrounds).
2. Get the zip onto the phone any way you like: USB cable, the Google Drive app, Bluetooth, a memory card.
3. In the app: **Import zip** and pick it. The zip holds the WebKaraoke folder itself, so it lands in internal storage ready to use; files already there are kept.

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
numbered automatically. If your files are named `Artist - Title`, change it in **Settings → General → More options**.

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

## YouTube songs

Open **Search songs → YouTube** (or the **YouTube** tab on the phone remote). There are three ways to add a song, and all
can be reserved like any other song:

- **Share it** (Android phones with this app). In the YouTube app, open the song and tap **Share → Web Karaoke**. It shows up ready to reserve. If a TV or computer is the karaoke screen, the song opens in the remote instead.
- **Paste a link.** In YouTube, open the song, tap **Share → Copy link**, and paste it in the box. No key and no daily limit.
- **Search by name.** Type a song and tap **Search**. This needs a free Google key, made once:

  1. Open [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com), sign in, make a project (any name) and tap **Enable**.
  2. Open [Credentials](https://console.cloud.google.com/apis/credentials) → **Create credentials** → **API key**. Limit it to **YouTube Data API v3** if asked.
  3. Paste the key in the YouTube tab.

The key stays on the device that runs the app (on a PC in `.web-karaoke-youtube-key` in your home folder, on Android in the
app's private settings). It is never sent to the remotes or TV browsers. Don't put it in this repository.

Songs you play are kept under **Your YouTube songs**, so a link is needed only once. Tap ★ to keep a song on top. Songs without
a ★ make room for newer ones after 60. The list is kept on the karaoke screen and shown on every remote.

Good to know:

- Google allows about 100 searches a day for free.
- **Ads:** videos play in YouTube's own player, so some may start with an ad. The app doesn't block ads or download videos, because YouTube's rules forbid both.
- Some owners don't allow their videos in other apps. Those say so and the next song starts.
- Play YouTube songs on the main phone, or on the PC at `http://localhost:8080`. On a TV browser that opened the Wi-Fi address (`http://192.168…`) YouTube refuses many more videos.
- Volume and tempo work. Key change, melody guide, lyrics design and score don't.
- YouTube songs pause when the screen or app is hidden.

## Live lyrics on every phone

While a song plays, tap the title at the top of the phone remote (**🎤 Live lyrics**). The words move and change color
together with the karaoke screen, so the singer can read them from a phone and the others can sing along.

- The phones make no sound; the music comes from the karaoke screen only.
- The phone's screen stays on while the view is open. The buttons below change the key and the size of the words (each phone has its own size).
- YouTube songs show only the title, because their words are inside the video. Songs without lyrics show a short note.
- Use it on phones that opened the remote link. The phone or PC that is the karaoke screen already shows the words.

## Settings, score and the clean screen

The phone or computer that runs the app is in charge:

- **⚙️ Settings** are on its start page, and in the **Controls** tab of its remote: background, lyrics design, sound, score and more. The other phones only have the singing controls. A laptop that runs the server also has them on the karaoke screen (`O`).
- **The settings are saved there**, not on the TV. Change to another TV or laptop and it looks the same. Only the volume, sound quality and camera belong to each screen. (The computer version keeps them in `.web-karaoke-settings.json` in your home folder.)
- **It listens for the score**, so every singer has the same microphone. Keep the app open there (its start page or Remote) with the screen on while singing, and put it near the singer; a bar shows when it listens. If it stops during a song, the karaoke screen says so. Only how loud and how high the voice is goes to the karaoke screen, never the sound. If it heard less than half of a song, there is no score, and the karaoke screen says so. **Next** during the ending music, when the singing is over, still gives the score. Browsers don't let other phones on the Wi-Fi use their microphone for this.
- **The karaoke screen shows no buttons** once a phone is the remote. Touch it or press a key to see them for a few seconds. For full screen, press `F` or ⛶ on the TV or laptop itself; browsers don't let a phone do that.
- **The QR code** stays at the top right, so anyone can join at any time. Lyrics and YouTube's player keep clear of it.
- **Backgrounds:** 21 animated ones (galaxy, aurora, sky lanterns, fireworks, sunset beach and more), or **Mix** for another one with each song. If the browser can't keep up, the background gets simpler by itself, so the lyrics stay smooth. Some need a graphics chip; a TV without one shows Stage lights instead.

## Reserved songs and top scores

Open **Reserved songs** (or the **Queue** tab on the phone remote).

- **Fair turns** (off at first): whoever sang longest ago is next, so one person with five songs doesn't make everyone wait. People are told apart by the name they typed on the remote, or by their phone if they typed none. Songs picked on the karaoke screen itself count as one singer. **⇧ Next** on the screen still puts a song first. With fair turns on, **1st Reserve** on a phone means "first of my own songs".
- **The list survives a restart.** If the app closes or the phone restarts, the songs are back when the karaoke screen opens (for 12 hours). Press **▶ Start** to go on.
- **🏆 Top scores** counts every song. If the same singer sings the same song again, the better score stays. The top 10 is in the top left corner of the karaoke screen, three at a time, scrolling slowly: with every score, on the start page, and during songs (not over videos, or where the lyrics need the room). "Show the top 10 during songs" in Settings turns the last one off. Type your name on the remote to be on the list; without a name it says Guest. Only songs with a score count, so not YouTube songs. The list is saved on the phone or computer that runs the app, so every TV and laptop shows the same one; On the karaoke screen, and in the remote of the device that runs the app (**Queue** tab → **🏆 Top scores**), **✕** deletes one score and **Clear all** deletes everything, on every screen. (The computer version keeps it in `.web-karaoke-scores.json` in your home folder.)

## Controls (keyboard / TV remote)

| Key | Action |
| --- | --- |
| `0`–`9` then `Enter` | Reserve a song by number (`Shift+Enter` = reserve as next song) |
| `S` | Search songs (`Enter` reserve, `P` reserve as next song, `→` play now) |
| `Q` / `M` / `O` / `R` | Queue / Media player (when the folder has videos or music) / Settings / Phone remote |
| `Space` | Play / pause |
| `N` | Next song |
| `-` / `+` | Key down / up (MIDI/KAR songs) |
| `[` / `]` | Slower / faster |
| `F` | Full screen |
| Arrows, `Enter`, `Esc` | Move around the on-screen controls (D-pad) |

## Notes

- **No built-in songs.** Songs come only from your own folder. The app does not download the Android app's prebuilt song pack.
- **Key change works on MIDI/KAR songs only.** Tempo works on all songs.
- **Android bridge:** while the karaoke screen is open (it can hold YouTube's player), the app refuses every `Android.*` call except full screen and the two lock checks. New bridge methods need the same `controlPage` check.
- **Development:** `npm run build` re-bundles the synthesizer ([spessasynth_lib](https://github.com/spessasus/spessasynth_lib), Apache-2.0) into `public/vendor`.
