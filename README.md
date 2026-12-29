# Robot Updates

Update your ESP32 robots over Wi-Fi, but only with code you've approved. Drop the compiled sketch on a page on your laptop and approve that exact file in [1claw](https://1claw.co). Each robot checks the approval itself before it installs anything.

<img src="screenshots/robots.png" alt="Robots page: a black line for each robot, with a stop for every version and the boards that run it">
<p>
  <img src="screenshots/new-version.png" width="49%" alt="Details read from the compiled sketch, with a field for what changed">
  <img src="screenshots/approval.png" width="49%" alt="Waiting for approval, with the file code to compare in 1claw">
</p>

The screenshots use sample data.

- [Features](#features)
- [Try the demo](#try-the-demo)
- [Set it up](#set-it-up)
- [Release a version](#release-a-version)
- [Privacy and safety](#privacy-and-safety)
- [How it works](#how-it-works)
- [Limitations](#limitations)
- [Development](#development)
- [Credits](#credits)

## Features

- **No cable:** after the first USB flash, new versions reach all your boards over Wi-Fi.
- **One approval per version:** 1claw shows what changed and a short file code, and you approve in its dashboard or from its email.
- **The robot decides:** it refuses files you didn't approve, older versions and code for another robot, even if someone on the Wi-Fi pretends to be your laptop.
- **Never while driving:** a robot only looks for updates when your sketch tells it to.
- **Goes back by itself:** if a new version crashes or can't reach the network, the next restart brings back the old one.
- **All your boards on one page:** which version each one runs, when it was last seen, and whether anybody approved that file.
- **Nothing else to install:** the app only needs Node.js, and the library only needs the ESP32 boards package.

## Try the demo

You need [Node.js](https://nodejs.org/) 22.9 or newer.

```bash
git clone https://github.com/Sasukappa/robot-updates.git
cd robot-updates
npm run demo
```

Open <http://localhost:4200>. The demo has pretend boards and a pretend 1claw, so you don't need a robot or an account. Choose **New version > Use a sample instead**, approve it, and watch the boards take it over.

## Set it up

### On your laptop

1. **Get a 1claw key.** Create a free account at [1claw.co](https://1claw.co). In its dashboard, open **Agents > New Agent**, keep the default settings, and copy the key at the end. It starts with `ocv_` and is shown only once.
2. **Save the key.** Copy `.env.example` to `.env` and paste the key after `ONECLAW_AGENT_KEY=`.
3. **Start the app** and open <http://localhost:4200>:

   ```bash
   npm start
   ```

4. **Let the boards in** if your laptop has a firewall. They use port 4201. With ufw on Linux, run `sudo ufw allow 4201`. On Windows, allow Node.js when it asks.

### On your robot

1. In the Arduino IDE, install the **esp32** boards package by Espressif, version 3.3 or newer.
2. Copy the folder [`arduino/RobotUpdates`](arduino/RobotUpdates) into the `libraries` folder of your sketchbook. **File > Preferences** shows where the sketchbook is.
3. Add the library to your sketch. The app's **Set up** page has these lines with your approval ID filled in:

   ```cpp
   #include <WiFi.h>
   #include <RobotUpdates.h>

   RobotUpdates updates(
     ROBOT("line-robot", 1), // the robot's name and this version
     "your approval ID"
   );

   void setup() {
     WiFi.begin("your network", "its password");
     updates.check();
   }

   void loop() {
     // Only while the robot stands still: an update restarts it.
     updates.checkEvery(60);
   }
   ```

4. Flash it over USB once. Keep a partition scheme with OTA, like the default one. A few seconds later the board shows up in the app.

An update can take a minute or two, so only call `check()` and `checkEvery()` while the robot stands still. Without a network, `check()` waits 10 seconds and then lets the sketch go on. `updates.check(2)` waits 2 seconds.

If a board doesn't show up, the **Set up** page lists what to look at.

## Release a version

1. Raise the number in `ROBOT(…)` and choose **Sketch > Export Compiled Binary**.
2. In the app, choose **New version** and drop the `.ino.bin` file from the `build` folder next to your sketch.
3. Write what changed, choose **Ask for approval** and open 1claw. If it shows the same file code as the app, approve.
4. Every board installs it at its next check. The app has to be running then.

If something is wrong with a version, open it and choose **Stop this version**. Boards that already have it keep it. To go back to older code, compile that code under a higher number and release it.

## Privacy and safety

- **1claw doesn't get your code.** It gets your note, the robot's name, the version, the chip, the size and a fingerprint of the file.
- **The page only works on your laptop.** It listens on `localhost`, refuses requests from other websites, and has no analytics or trackers.
- **Others on your Wi-Fi can download approved files** from port 4201 and pretend to be a board, but nothing else. A compiled sketch contains everything in your code, including Wi-Fi passwords, so only run the app in a network you trust.
- **The 1claw key can't approve anything.** Only a person can. Still, use an agent made just for this app, and don't give it access to your vaults.
- **Whoever can open your 1claw account or its emails can approve.** Protect both with two-factor authentication. If you add a passkey, the dashboard asks for your fingerprint or PIN each time.

Your files and approvals are in the `data` folder, which Git ignores. If you lose it, the boards keep working, and the next version only needs a higher number than the one they run.

## How it works

1. A compiled sketch ends with the SHA-256 hash of everything before it. The app reads that hash, the robot's name and the version from the file.
2. It asks 1claw to approve exactly that hash. When you approve, 1claw signs a [receipt](https://docs.1claw.co/docs/treasury/approval-receipts) with your decision, your account, the version and the hash.
3. The board finds the laptop on the Wi-Fi, says what it runs, and gets the receipt if there's something newer.
4. It doesn't have to trust the laptop, because it checks everything itself:

| Check | If it fails |
|---|---|
| 1claw signed the receipt, and it says **approved** | Refused |
| It comes from your 1claw account | Refused |
| It's for this robot, and the version is newer | Refused |
| The downloaded file has the approved hash | Refused |
| The new version starts and reaches the network | Back to the old version |

After three failed starts, the board leaves that version alone until there's a newer one.

All of this is in [`RobotUpdates.cpp`](arduino/RobotUpdates/src/RobotUpdates.cpp). The approval ID in your sketch is made of your 1claw account's ID and the public key 1claw signs with. Neither is secret.

## Limitations

- **It hasn't run on a physical board or with a real approval yet.** So far it's tested on an emulated ESP32 with a pretend 1claw, so keep a USB cable at hand the first time.
- **ESP32 chips only.** The flash memory needs room for two copies of your sketch. The library adds about 70 KB to one that already uses Wi-Fi.
- **Many university and guest networks keep devices apart.** A small router or a hotspot works.
- **Stopping isn't a recall.** The app no longer offers a stopped version, but its approval stays valid, so someone else on your Wi-Fi could still offer it to a board.
- **Anyone with a USB cable can still flash a board.** The app then shows it as off the track, but it only knows what the board says about itself.
- **1claw may change its signing key one day.** The app then asks for a new approval ID in your next version. Boards that miss that version need a USB flash.
- **1claw's free plan has 100 API calls a month.** A version uses about 5 if you approve it right away, about 15 if that takes ten minutes, and up to 40 if nobody answers all day. Boards don't use any.

## Development

There are no packages to install. Run the tests with:

```bash
npm test
```

The library has its own tests. They compile it and run it on an emulated ESP32, with crashes, power cuts and a laptop that lies. You need [`arduino-cli`](https://arduino.github.io/arduino-cli/) with the esp32 boards package, and Espressif's [QEMU](https://github.com/espressif/qemu/releases):

```bash
npm run test:board
```

| Folder | Contents |
|---|---|
| [`app`](app) | The page |
| [`src`](src) | The local server, the 1claw client, the pretend 1claw and boards |
| [`arduino`](arduino/RobotUpdates) | The library for the robot |
| [`test`](test) | Tests |

If port 4200 is taken, set another one with `PORT=4300 npm start`. Boards always use port 4201.

## Credits

- [Barlow](https://github.com/jpt/barlow) is the font.
- The emulator tests use a network driver from [ESP-IDF](https://github.com/espressif/esp-idf).

Their licenses are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

This is an independent project. It isn't made or endorsed by 1claw or Espressif.

## License

[MIT](LICENSE)
